function isReadableSkill(skill) {
  return skill.status === 'approved' &&
    (skill.visibility === 'public' || skill.visibility === 'internal');
}

export function rewriteLocalSkillsDetailUrl(requestUrl) {
  const url = new URL(requestUrl, 'http://localhost');
  if (!/^\/skills\/[^/]+\/?$/.test(url.pathname)) return null;
  return `/skills${url.search}`;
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

export function resolveLocalApiRequest(requestUrl, skills, method = 'GET') {
  const url = new URL(requestUrl, 'http://localhost');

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