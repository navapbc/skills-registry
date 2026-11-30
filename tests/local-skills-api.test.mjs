import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { persistLocalRegistry, resolveLocalApiRequest, rewriteLocalSkillsDetailUrl, rewriteLocalCategoryDetailUrl } from '../src/lib/local-skills-api.mjs';

const skills = [
  { slug: 'public-skill', type: 'skill', plugin: 'alpha', status: 'approved', visibility: 'public' },
  { slug: 'internal-agent', type: 'agent', plugin: 'beta', status: 'approved', visibility: 'internal' },
  { slug: 'pending-skill', type: 'skill', plugin: 'alpha', status: 'pending', visibility: 'public' },
  { slug: 'hidden-skill', type: 'skill', plugin: 'alpha', status: 'approved', visibility: 'hidden' },
];

describe('local skills API', () => {
  it('rewrites a local skill detail URL to the client-rendered page shell', () => {
    expect(rewriteLocalSkillsDetailUrl('/skills/init')).toBe('/skills');
    expect(rewriteLocalSkillsDetailUrl('/skills/init?from=search')).toBe('/skills?from=search');
    expect(rewriteLocalSkillsDetailUrl('/skills')).toBeNull();
  });

  it('rewrites local category detail URLs without changing unrelated routes', () => {
    expect(rewriteLocalCategoryDetailUrl('/category/research-and-analyze')).toBe('/category');
    expect(rewriteLocalCategoryDetailUrl('/category/engineering?source=home')).toBe('/category?source=home');
    expect(rewriteLocalCategoryDetailUrl('/category')).toBeNull();
    expect(rewriteLocalCategoryDetailUrl('/skills/init')).toBeNull();
  });

  it('returns readable skills with the API list filters', () => {
    const result = resolveLocalApiRequest('/api/skills?type=skill&plugin=alpha', skills);

    expect(result).toEqual({
      status: 200,
      body: { skills: [skills[0]] },
    });
  });

  it('supports the slugs batch filter', () => {
    const result = resolveLocalApiRequest('/api/skills?slugs=public-skill%2Cinternal-agent', skills);

    expect(result.body.skills.map((skill) => skill.slug)).toEqual(['public-skill', 'internal-agent']);
  });

  it('returns one readable skill for the detail route', () => {
    expect(resolveLocalApiRequest('/api/skills/public-skill', skills)).toEqual({
      status: 200,
      body: skills[0],
    });
  });

  it('does not expose pending or hidden records', () => {
    expect(resolveLocalApiRequest('/api/skills/pending-skill', skills).status).toBe(403);
    expect(resolveLocalApiRequest('/api/skills/hidden-skill', skills).status).toBe(403);
  });

  it('returns the local admin identity without overwriting browser-stored favorites', () => {
    const result = resolveLocalApiRequest('/api/users/me', skills);

    expect(result.status).toBe(200);
    expect(result.body.role).toBe('admin');
    expect(result.body).not.toHaveProperty('favorites');
  });

  it('derives plugin summaries from readable skills', () => {
    const result = resolveLocalApiRequest('/api/plugins', skills);

    expect(result.body.plugins).toEqual([
      { slug: 'alpha', name: 'alpha', description: '', skills_count: 1, agents_count: 0 },
      { slug: 'beta', name: 'beta', description: '', skills_count: 0, agents_count: 1 },
    ]);
  });

  it('accepts analytics and local favorites writes without persistence', () => {
    expect(resolveLocalApiRequest('/api/hub-log', skills, 'POST')).toEqual({ status: 204, body: null });
    expect(resolveLocalApiRequest('/api/users/me/favorites', skills, 'PUT')).toEqual({ status: 204, body: null });
    expect(resolveLocalApiRequest('/api/users/me/installed', skills, 'PUT')).toEqual({ status: 204, body: null });
  });

  it('updates skill content and metadata without changing its identity or provenance', () => {
    const original = { ...skills[0], name: 'Original skill', source: 'github', created_by: 'system', created_at: '2026-01-01' };
    const result = resolveLocalApiRequest('/api/skills/public-skill', [original], 'PUT', {
      slug: 'renamed-slug',
      source: 'user-submitted',
      created_by: 'attacker',
      created_at: 'changed',
      name: 'Updated skill',
      content: '# Updated Markdown',
      categories: ['engineering'],
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      slug: 'public-skill',
      source: 'github',
      created_by: 'system',
      created_at: '2026-01-01',
      name: 'Updated skill',
      content: '# Updated Markdown',
      categories: ['engineering'],
    });
    expect(result.updatedSkills[0].name).toBe('Updated skill');
    expect(original.name).toBe('Original skill');
  });

  it('normalizes and persists multiple category IDs on skill updates', () => {
    const result = resolveLocalApiRequest('/api/skills/public-skill', skills, 'PUT', {
      category: ['build-and-ship', 'write-and-review'],
    });
    expect(result.updatedSkills[0].category).toEqual(['build-and-ship', 'write-and-review']);
    expect(resolveLocalApiRequest('/api/skills/public-skill', skills, 'PUT', { category: 'build-and-ship' }).body.category)
      .toEqual(['build-and-ship']);
    expect(resolveLocalApiRequest('/api/skills/public-skill', skills, 'PUT', { category: [42] }).status).toBe(400);
  });

  it('creates and deletes skills through the local API contract', () => {
    const newSkill = {
      slug: 'new-skill', name: 'New Skill', description: 'A new skill', plugin: 'alpha',
      repo: 'org/alpha', path: 'SKILL.md', author: 'local', compatibility: ['claude-code'], type: 'skill',
    };
    const created = resolveLocalApiRequest('/api/skills', skills, 'POST', newSkill);
    expect(created.status).toBe(201);
    expect(created.updatedSkills).toHaveLength(skills.length + 1);

    const deleted = resolveLocalApiRequest('/api/skills/new-skill', created.updatedSkills, 'DELETE');
    expect(deleted).toMatchObject({ status: 200, body: { deleted: 'new-skill' } });
    expect(deleted.updatedSkills).toHaveLength(skills.length);
  });

  it('atomically persists the registry JSON to the selected file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-skills-registry-'));
    const filePath = join(dir, 'skills.json');
    const registry = { skills: [{ slug: 'persisted', content: '# Saved' }] };

    try {
      await writeFile(filePath, '{}', 'utf8');
      await persistLocalRegistry(filePath, registry);
      expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual(registry);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('serves the admin dashboard and tabs from local data', () => {
    expect(resolveLocalApiRequest('/api/admin/queue', skills).body.skills).toEqual([skills[2]]);
    expect(resolveLocalApiRequest('/api/admin/skills', skills).body.skills).toEqual(skills);
    expect(resolveLocalApiRequest('/api/admin/users', skills).body.users[0].role).toBe('admin');
    expect(resolveLocalApiRequest('/api/admin/audit', skills).body.events).toEqual([]);
    expect(resolveLocalApiRequest('/api/admin/analytics', skills).status).toBe(200);
  });

  it('leaves unrelated routes to the normal dev server', () => {
    expect(resolveLocalApiRequest('/api/unknown', skills)).toBeNull();
  });
});