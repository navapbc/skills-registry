import { rename, writeFile } from 'node:fs/promises';
import { normalizeCategoryValue } from '../../functions/api/lib/categories.mjs';

function isReadableSkill(skill) {
  return skill.status === 'approved' &&
    (skill.visibility === 'public' || skill.visibility === 'internal');
}

export function rewriteLocalSkillsDetailUrl(requestUrl) {
  const url = new URL(requestUrl, 'http://localhost');
  if (!/^\/skills\/[^/]+\/?$/.test(url.pathname)) return null;
  return `/skills${url.search}`;
}

export function rewriteLocalCategoryDetailUrl(requestUrl) {
  const url = new URL(requestUrl, 'http://localhost');
  if (!/^\/category\/[^/]+\/?$/.test(url.pathname)) return null;
  return `/category${url.search}`;
}

function localPlugins(skills) {
  const plugins = new Map();
  for (const skill of skills.filter(isReadableSkill)) {
    if (!skill.plugin) continue;
    let plugin = plugins.get(skill.plugin);
    if (!plugin) {
      plugin = {
        slug: skill.plugin,
        name: skill.repo?.split('/').pop() || skill.plugin,
        description: '',
        skills_count: 0,
        agents_count: 0,
      };
      plugins.set(skill.plugin, plugin);
    }
    if (skill.type === 'agent') plugin.agents_count++;
    else plugin.skills_count++;
  }
  return [...plugins.values()];
}

const LOCAL_ADMIN = {
  user_id: 'local@localhost',
  email: 'local@localhost',
  name: 'Local Admin',
  role: 'admin',
};

const VALID_VISIBILITY = new Set(['public', 'private', 'hidden']);

export function resolveLocalApiRequest(requestUrl, registryOrSkills, method = 'GET', body = null) {
  const url = new URL(requestUrl, 'http://localhost');
  const skills = Array.isArray(registryOrSkills) ? registryOrSkills : (registryOrSkills.skills ?? []);

  if (method === 'POST' && url.pathname === '/api/skills') {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { status: 400, body: { error: 'Invalid JSON' } };
    }
    const required = ['slug', 'name', 'description', 'plugin', 'repo', 'path', 'author', 'compatibility', 'type'];
    const missing = required.filter((field) => body[field] === undefined || body[field] === '');
    if (missing.length) return { status: 400, body: { error: `Missing fields: ${missing.join(', ')}` } };
    const category = normalizeCategoryValue(body.category);
    if (category === null) return { status: 400, body: { error: 'category must be a string or an array of nonempty strings' } };
    if (skills.some((skill) => skill.slug === body.slug)) {
      return { status: 409, body: { error: `Slug "${body.slug}" already exists` } };
    }

    const now = new Date().toISOString();
    const skill = {
      ...body,
      status: 'approved',
      visibility: body.visibility ?? 'public',
      source: 'user-submitted',
      created_by: LOCAL_ADMIN.user_id,
      created_at: now,
      updated_at: now,
      version: body.version ?? '1.0.0',
      sensitive_data: body.sensitive_data ?? false,
      content: body.content ?? '',
      tags: body.tags ?? [],
      category,
      last_updated: now,
    };
    return { status: 201, body: skill, updatedSkills: [...skills, skill] };
  }

  if (method === 'POST' && url.pathname === '/api/admin/enterprise-skills') {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { status: 400, body: { error: 'Invalid JSON' } };
    }
    if (!body.slug || !body.name || !body.description) {
      return { status: 400, body: { error: 'slug, name, and description are required' } };
    }
    if (skills.some((skill) => skill.slug === body.slug)) {
      return { status: 409, body: { error: `Slug "${body.slug}" already exists` } };
    }

    const now = new Date().toISOString();
    const skill = {
      slug: body.slug,
      name: body.name,
      description: body.description,
      tags: body.tags ?? [],
      docs_url: body.docs_url ?? '',
      source: 'anthropic-enterprise',
      type: 'skill',
      status: 'approved',
      visibility: VALID_VISIBILITY.has(body.visibility) ? body.visibility : 'public',
      created_by: LOCAL_ADMIN.user_id,
      created_at: now,
      updated_at: now,
      last_updated: now,
    };
    return { status: 201, body: skill, updatedSkills: [...skills, skill] };
  }

  if (method === 'POST' && url.pathname === '/api/hub-log') {
    return { status: 204, body: null };
  }

  if (method === 'GET' && url.pathname === '/api/users/me') {
    return { status: 200, body: LOCAL_ADMIN };
  }

  if (method === 'PUT' && /^\/api\/users\/me\/(favorites|installed)$/.test(url.pathname)) {
    return { status: 204, body: null };
  }

  if (method === 'GET' && url.pathname === '/api/plugins') {
    return { status: 200, body: { plugins: localPlugins(skills) } };
  }

  if (method === 'GET' && url.pathname === '/api/admin/queue') {
    return { status: 200, body: { skills: skills.filter((skill) => skill.status === 'pending') } };
  }

  if (method === 'GET' && url.pathname === '/api/admin/skills') {
    return { status: 200, body: { skills } };
  }

  if (method === 'GET' && url.pathname === '/api/admin/enterprise-skills') {
    const enterpriseSources = new Set(['enterprise', 'anthropic-enterprise', 'anthropic-builtin']);
    return { status: 200, body: { skills: skills.filter((skill) => enterpriseSources.has(skill.source)) } };
  }

  if (method === 'GET' && url.pathname === '/api/admin/users') {
    return { status: 200, body: { users: [{ ...LOCAL_ADMIN }] } };
  }

  if (method === 'GET' && url.pathname === '/api/admin/audit') {
    return { status: 200, body: { events: [] } };
  }

  if (method === 'GET' && url.pathname === '/api/admin/analytics') {
    return { status: 200, body: { topSkills: [], topSearches: [], filterUsage: [], window_days: 28 } };
  }

  const enterpriseMatch = url.pathname.match(/^\/api\/admin\/enterprise-skills\/([^/]+)$/);
  if (enterpriseMatch && ['PUT', 'DELETE'].includes(method)) {
    const slug = decodeURIComponent(enterpriseMatch[1]);
    const index = skills.findIndex((skill) => skill.slug === slug);
    if (index < 0) return { status: 404, body: { error: 'Not found' } };
    const existing = skills[index];

    if (method === 'DELETE') {
      return {
        status: 200,
        body: { deleted: slug },
        updatedSkills: skills.filter((skill) => skill.slug !== slug),
      };
    }
    if (existing.source === 'anthropic-builtin') {
      return { status: 403, body: { error: 'Anthropic built-in skills cannot be edited' } };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { status: 400, body: { error: 'Invalid JSON' } };
    }

    const updated = {
      ...existing,
      name: body.name ?? existing.name,
      description: body.description ?? existing.description,
      tags: body.tags ?? existing.tags ?? [],
      docs_url: body.docs_url ?? existing.docs_url ?? '',
      ...(body.visibility != null && VALID_VISIBILITY.has(body.visibility) && { visibility: body.visibility }),
      updated_at: new Date().toISOString(),
      updated_by: LOCAL_ADMIN.user_id,
    };
    const updatedSkills = [...skills];
    updatedSkills[index] = updated;
    return { status: 200, body: updated, updatedSkills };
  }

  const actionMatch = url.pathname.match(/^\/api\/skills\/([^/]+)\/(approve|reject)$/);
  if (method === 'POST' && actionMatch) {
    const slug = decodeURIComponent(actionMatch[1]);
    const index = skills.findIndex((skill) => skill.slug === slug);
    if (index < 0) return { status: 404, body: { error: 'Not found' } };
    const existing = skills[index];
    const now = new Date().toISOString();
    const updated = actionMatch[2] === 'approve'
      ? {
          ...existing,
          status: 'approved',
          visibility: body?.visibility ?? existing.visibility ?? 'public',
          updated_at: now,
          approved_by: LOCAL_ADMIN.user_id,
        }
      : {
          ...existing,
          status: 'rejected',
          rejection_reason: body?.reason ?? '',
          updated_at: now,
          rejected_by: LOCAL_ADMIN.user_id,
        };
    const updatedSkills = [...skills];
    updatedSkills[index] = updated;
    return { status: 200, body: updated, updatedSkills };
  }

  const skillMatch = url.pathname.match(/^\/api\/skills\/([^/]+)$/);
  if (skillMatch && ['PUT', 'DELETE'].includes(method)) {
    const slug = decodeURIComponent(skillMatch[1]);
    const index = skills.findIndex((skill) => skill.slug === slug);
    if (index < 0) return { status: 404, body: { error: 'Not found' } };

    if (method === 'DELETE') {
      return {
        status: 200,
        body: { deleted: slug },
        updatedSkills: skills.filter((skill) => skill.slug !== slug),
      };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { status: 400, body: { error: 'Invalid JSON' } };
    }

    const existing = skills[index];
    const category = body.category === undefined ? undefined : normalizeCategoryValue(body.category);
    if (category === null) return { status: 400, body: { error: 'category must be a string or an array of nonempty strings' } };
    const updated = {
      ...existing,
      ...body,
      slug,
      source: existing.source,
      created_by: existing.created_by,
      created_at: existing.created_at,
      updated_at: new Date().toISOString(),
      updated_by: LOCAL_ADMIN.user_id,
      status: body.status ?? existing.status,
      tags: body.tags ?? existing.tags ?? [],
      ...(category !== undefined && { category }),
    };
    const updatedSkills = [...skills];
    updatedSkills[index] = updated;
    return { status: 200, body: updated, updatedSkills };
  }

  if (method !== 'GET') return null;

  if (url.pathname === '/api/skills') {
    let visible = skills.filter(isReadableSkill);
    const type = url.searchParams.get('type');
    const plugin = url.searchParams.get('plugin');
    const slugs = url.searchParams.get('slugs');

    if (type) visible = visible.filter((skill) => skill.type === type);
    if (plugin) visible = visible.filter((skill) => skill.plugin === plugin);
    if (slugs) {
      const requestedSlugs = new Set(slugs.split(',').map((slug) => slug.trim()).filter(Boolean).slice(0, 100));
      visible = visible.filter((skill) => requestedSlugs.has(skill.slug));
    }

    return { status: 200, body: { skills: visible } };
  }

  const match = url.pathname.match(/^\/api\/skills\/([^/]+)$/);
  if (!match) return null;

  let slug;
  try {
    slug = decodeURIComponent(match[1]);
  } catch {
    return { status: 404, body: { error: 'Not found' } };
  }

  const skill = skills.find((item) => item.slug === slug);
  if (!skill) return { status: 404, body: { error: 'Not found' } };
  if (!isReadableSkill(skill)) return { status: 403, body: { error: 'Forbidden' } };
  return { status: 200, body: skill };
}

export async function persistLocalRegistry(filePath, registry) {
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(registry, null, 4)}\n`, 'utf8');
  await rename(tempPath, filePath);
}