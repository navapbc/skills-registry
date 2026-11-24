import { describe, expect, it } from 'vitest';
import { resolveLocalApiRequest, rewriteLocalSkillsDetailUrl } from '../src/lib/local-skills-api.mjs';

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