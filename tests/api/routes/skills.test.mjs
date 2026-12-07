import { vi, describe, it, expect, beforeEach } from 'vitest';
import { createHmac } from 'crypto';

const { TEST_SECRET, mockSend } = vi.hoisted(() => ({
  TEST_SECRET: 'test-secret-value-32-chars-min!!',
  mockSend: vi.fn(),
}));

vi.mock('@aws-sdk/client-ssm', () => ({
  SSMClient: vi.fn(function () {
    return { send: vi.fn().mockResolvedValue({ Parameter: { Value: TEST_SECRET } }) };
  }),
  GetParameterCommand: vi.fn(),
}));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn(function () {}),
}));

vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: vi.fn(function () { return { send: mockSend }; }) },
  GetCommand: vi.fn(function (p) { return { type: 'Get', params: p }; }),
  PutCommand: vi.fn(function (p) { return { type: 'Put', params: p }; }),
  UpdateCommand: vi.fn(function (p) { return { type: 'Update', params: p }; }),
  DeleteCommand: vi.fn(function (p) { return { type: 'Delete', params: p }; }),
  ScanCommand: vi.fn(function (p) { return { type: 'Scan', params: p }; }),
  QueryCommand: vi.fn(function (p) { return { type: 'Query', params: p }; }),
  BatchGetCommand: vi.fn(function (p) { return { type: 'BatchGet', params: p }; }),
}));

import { app } from '../../../functions/api/index.mjs';

function makeSessionCookie(email = 'user@navapbc.com') {
  const b64 = (s) =>
    Buffer.from(s).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64(JSON.stringify({ sub: email, name: 'Test', exp: Math.floor(Date.now() / 1000) + 3600 }));
  const sig = createHmac('sha256', TEST_SECRET)
    .update(`${h}.${p}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `__session=${h}.${p}.${sig}`;
}

const USER_RECORD  = { user_id: 'user@navapbc.com',  email: 'user@navapbc.com',  name: 'Test',  role: 'user'  };
const ADMIN_RECORD = { user_id: 'admin@navapbc.com', email: 'admin@navapbc.com', name: 'Admin', role: 'admin' };
const MAINTAIN_RECORD = { user_id: 'maintain@navapbc.com', email: 'maintain@navapbc.com', name: 'Maintainer', role: 'maintain' };

beforeEach(() => mockSend.mockReset());

describe('GET /api/skills', () => {
  it('returns 401 without session cookie', async () => {
    const res = await app.request('/api/skills');
    expect(res.status).toBe(401);
  });

  it('returns approved public skills and filters private ones from other users', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({
        Items: [
          { slug: 'test-skill', name: 'Test', status: 'approved', visibility: 'public',  created_by: 'system' },
          { slug: 'private',    name: 'Priv', status: 'approved', visibility: 'private', created_by: 'other@navapbc.com' },
        ],
      });

    const res = await app.request('/api/skills', { headers: { Cookie: makeSessionCookie() } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills).toHaveLength(1);
    expect(body.skills[0].slug).toBe('test-skill');
  });

  it('returns categories from API records without changing legacy values', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({
        Items: [
          { slug: 'multi', status: 'approved', visibility: 'public', category: ['engineering', 'build-and-ship'] },
          { slug: 'legacy', status: 'approved', visibility: 'public', category: 'engineering' },
        ],
      });

    const res = await app.request('/api/skills', { headers: { Cookie: makeSessionCookie() } });
    expect(res.status).toBe(200);
    expect((await res.json()).skills.map(skill => skill.category)).toEqual([
      ['engineering', 'build-and-ship'],
      'engineering',
    ]);
  });

  it('filters out hidden skills from regular users', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({
        Items: [
          { slug: 'public-skill',  name: 'Public',  status: 'approved', visibility: 'public',  created_by: 'system' },
          { slug: 'hidden-skill',  name: 'Hidden',  status: 'approved', visibility: 'hidden',  created_by: 'system' },
          { slug: 'own-hidden',    name: 'OwnHide', status: 'approved', visibility: 'hidden',  created_by: 'user@navapbc.com' },
        ],
        LastEvaluatedKey: undefined,
      });

    const res = await app.request('/api/skills', { headers: { Cookie: makeSessionCookie() } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills).toHaveLength(1);
    expect(body.skills[0].slug).toBe('public-skill');
  });

  it('admin does NOT see hidden skills via public list endpoint (cache safety)', async () => {
    // /api/skills is cached by CloudFront without the session cookie in the cache key,
    // so one cached response is shared by all users. Hidden skills must be excluded
    // unconditionally to prevent an admin request from leaking them to regular users
    // via that shared cache. Admins use /api/admin/skills for the full list.
    mockSend
      .mockResolvedValueOnce({ Item: ADMIN_RECORD })
      .mockResolvedValueOnce({
        Items: [
          { slug: 'public-skill', name: 'Public', status: 'approved', visibility: 'public', created_by: 'system' },
          { slug: 'hidden-skill', name: 'Hidden', status: 'approved', visibility: 'hidden', created_by: 'system' },
        ],
        LastEvaluatedKey: undefined,
      });

    const res = await app.request('/api/skills', { headers: { Cookie: makeSessionCookie('admin@navapbc.com') } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills).toHaveLength(1);
    expect(body.skills[0].slug).toBe('public-skill');
  });
});

describe('POST /api/skills', () => {
  it('persists engineering alongside other categories on creation', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'new-skill', name: 'New Skill', description: 'A new skill',
        plugin: 'my-plugin', repo: 'navapbc/my-plugin', path: 'skills/new-skill/SKILL.md',
        author: 'user@navapbc.com', compatibility: ['claude-code'], type: 'skill',
        category: ['engineering', 'build-and-ship'],
      }),
    });

    expect(res.status).toBe(201);
    expect((await res.json()).category).toEqual(['engineering', 'build-and-ship']);
    const put = mockSend.mock.calls.find(([command]) => command.type === 'Put' && command.params.Item.slug === 'new-skill');
    expect(put[0].params.Item.category).toEqual(['engineering', 'build-and-ship']);
  });

  it('creates skill with status=pending for regular user', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'new-skill', name: 'New Skill', description: 'A new skill',
        plugin: 'my-plugin', repo: 'navapbc/my-plugin', path: 'skills/new-skill/SKILL.md',
        author: 'user@navapbc.com', compatibility: ['claude-code'], type: 'skill',
      }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.status).toBe('pending');
    expect(body.created_by).toBe('user@navapbc.com');
    expect(body.source).toBe('user-submitted');
  });

  it('creates skill with status=approved for admin', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: ADMIN_RECORD })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie('admin@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'admin-skill', name: 'Admin Skill', description: 'An admin-created skill',
        plugin: 'my-plugin', repo: 'navapbc/my-plugin', path: 'skills/admin-skill/SKILL.md',
        author: 'admin@navapbc.com', compatibility: [], type: 'skill',
      }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.status).toBe('approved');
  });

  it('returns 400 for missing required fields', async () => {
    mockSend.mockResolvedValueOnce({ Item: USER_RECORD });

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Missing slug' }),
    });

    expect(res.status).toBe(400);
  });
});

describe('PUT /api/skills/:slug', () => {
  it('stores multiple categories and rejects malformed category values', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', created_by: 'other', status: 'approved' } })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const response = await app.request('/api/skills/other-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: ['engineering', 'write-and-review'] }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).category).toEqual(['engineering', 'write-and-review']);
    const put = mockSend.mock.calls.find(([command]) => command.type === 'Put' && command.params.Item.slug === 'other-skill');
    expect(put[0].params.Item.category).toEqual(['engineering', 'write-and-review']);

    mockSend.mockReset();
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', created_by: 'other', status: 'approved' } });
    const invalid = await app.request('/api/skills/other-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: [42] }),
    });
    expect(invalid.status).toBe(400);
  });

  it('normalizes a legacy category string when updating a skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', created_by: 'other', status: 'approved' } })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills/other-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'engineering' }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).category).toEqual(['engineering']);
  });

  it('allows maintain to edit another user skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', created_by: 'other@navapbc.com', status: 'approved' } })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills/other-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated Name', description: 'Updated desc' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('approved');
  });
});

describe('DELETE /api/skills/:slug', () => {
  it('returns 403 for user deleting own skill (now admin-only)', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'my-skill', created_by: 'user@navapbc.com', status: 'pending' } });

    const res = await app.request('/api/skills/my-skill', {
      method: 'DELETE',
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(403);
  });

  it('returns 403 when user tries to delete another user skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', created_by: 'other@navapbc.com', status: 'approved' } });

    const res = await app.request('/api/skills/other-skill', {
      method: 'DELETE',
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(403);
  });
});

describe('POST /api/skills/:slug/approve', () => {
  it('returns 403 for non-admin', async () => {
    mockSend.mockResolvedValueOnce({ Item: USER_RECORD });

    const res = await app.request('/api/skills/some-skill/approve', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(403);
  });

  it('approves skill for admin', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: ADMIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'some-skill', status: 'pending', created_by: 'user@navapbc.com' } })
      .mockResolvedValueOnce({ Attributes: { slug: 'some-skill', status: 'approved' } })
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills/some-skill/approve', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie('admin@navapbc.com') },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('approved');
  });
});

describe('POST /api/skills — maintain auto-approves', () => {
  it('creates skill with status=approved for maintain role', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'my-skill', name: 'My Skill', description: 'desc', plugin: 'p',
        repo: 'org/repo', path: 'SKILL.md', author: 'me',
        compatibility: ['claude-code'], type: 'skill',
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.status).toBe('approved');
  });
});


describe('POST /api/skills — tags field', () => {
  it('stores tags array when provided', async () => {
    let capturedItem;
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockImplementationOnce((cmd) => { capturedItem = cmd.params?.Item; return {}; })
      .mockResolvedValueOnce({});

    await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'tagged', name: 'Tagged', description: 'desc', plugin: 'p',
        repo: 'org/repo', path: 'SKILL.md', author: 'me',
        compatibility: ['claude-code'], type: 'skill', tags: ['testing', 'docs'],
      }),
    });
    expect(capturedItem?.tags).toEqual(['testing', 'docs']);
  });
});

describe('POST /api/skills/:slug/reject', () => {
  it('maintain can reject a pending skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'some-skill', status: 'pending', source: 'user-submitted', created_by: 'other@navapbc.com' } })
      .mockResolvedValueOnce({ Attributes: { slug: 'some-skill', status: 'rejected' } })
      .mockResolvedValueOnce({});
    const res = await app.request('/api/skills/some-skill/reject', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Not relevant' }),
    });
    expect(res.status).toBe(200);
  });
});

describe('DELETE /api/skills/:slug — admin succeeds', () => {
  it('admin can delete any skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: ADMIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'some-skill', created_by: 'user@navapbc.com' } })
      .mockResolvedValueOnce({})  // DeleteCommand
      .mockResolvedValueOnce({}); // writeAudit
    const res = await app.request('/api/skills/some-skill', {
      method: 'DELETE',
      headers: { Cookie: makeSessionCookie('admin@navapbc.com') },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deleted).toBe('some-skill');
  });
});

describe('GET /api/skills?slugs= — BatchGetItem fast path', () => {
  it('returns skills by slug list', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({
        Responses: {
          'undefined': [
            { slug: 'fix-bug', name: 'Fix Bug', status: 'approved', visibility: 'public', created_by: 'system' },
            { slug: 'test', name: 'Test', status: 'approved', visibility: 'public', created_by: 'system' },
          ],
        },
      });
    const res = await app.request('/api/skills?slugs=fix-bug%2Ctest', {
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills).toHaveLength(2);
  });
});

describe('GET /api/skills?type= — type filter', () => {
  it('filters skills by type', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({
        Items: [
          { slug: 'fix-bug', type: 'skill', status: 'approved', visibility: 'public', created_by: 'system' },
          { slug: 'my-agent', type: 'agent', status: 'approved', visibility: 'public', created_by: 'system' },
        ],
        LastEvaluatedKey: undefined,
      });
    const res = await app.request('/api/skills?type=skill', {
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills).toHaveLength(1);
    expect(body.skills[0].type).toBe('skill');
  });
});

describe('GET /api/skills?plugin= — plugin filter', () => {
  it('filters skills by plugin', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({
        Items: [
          { slug: 'fix-bug', plugin: 'my-plugin', type: 'skill', status: 'approved', visibility: 'public', created_by: 'system' },
          { slug: 'other', plugin: 'other-plugin', type: 'skill', status: 'approved', visibility: 'public', created_by: 'system' },
        ],
        LastEvaluatedKey: undefined,
      });
    const res = await app.request('/api/skills?plugin=my-plugin', {
      headers: { Cookie: makeSessionCookie() },
    });
    const body = await res.json();
    expect(body.skills).toHaveLength(1);
    expect(body.skills[0].plugin).toBe('my-plugin');
  });
});

describe('GET /api/skills/:slug — edge cases', () => {
  it('returns 404 when skill not found', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: undefined });
    const res = await app.request('/api/skills/missing', {
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(404);
  });

  it('returns 403 when user cannot read skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'private-skill', status: 'approved', visibility: 'private', created_by: 'other@navapbc.com' } });
    const res = await app.request('/api/skills/private-skill', {
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(403);
  });

  it('returns 403 for hidden skill even if user is the creator', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'hidden-skill', status: 'approved', visibility: 'hidden', created_by: 'user@navapbc.com' } });
    const res = await app.request('/api/skills/hidden-skill', {
      headers: { Cookie: makeSessionCookie() },
    });
    expect(res.status).toBe(403);
  });

  it('admin gets 403 for hidden skill on public detail endpoint (cache safety)', async () => {
    // Same CloudFront cache-safety reason as the list endpoint — a cached 200 response
    // from an admin request would be served to regular users. Admins use /api/admin/skills.
    mockSend
      .mockResolvedValueOnce({ Item: ADMIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'hidden-skill', status: 'approved', visibility: 'hidden', created_by: 'system' } });
    const res = await app.request('/api/skills/hidden-skill', {
      headers: { Cookie: makeSessionCookie('admin@navapbc.com') },
    });
    expect(res.status).toBe(403);
  });
});

describe('PUT /api/skills/:slug — edge cases', () => {
  it('returns 404 when skill not found', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: undefined });
    const res = await app.request('/api/skills/missing', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated' }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 403 when user tries to edit another user skill', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', created_by: 'other@navapbc.com', status: 'approved' } });

    const res = await app.request('/api/skills/other-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Hacked' }),
    });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/skills/:slug — happy path', () => {
  it('returns skill for authenticated user', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'public-skill', name: 'Public', status: 'approved', visibility: 'public', created_by: 'system' } });

    const res = await app.request('/api/skills/public-skill', { headers: { Cookie: makeSessionCookie() } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.slug).toBe('public-skill');
    expect(body.name).toBe('Public');
  });
});

describe('PUT /api/skills/:slug — provenance field protection', () => {
  it('preserves source, created_by, and created_at regardless of request body', async () => {
    let capturedItem;
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: {
        slug: 'my-skill',
        source: 'user-submitted',
        created_by: 'user@navapbc.com',
        created_at: '2026-01-01T00:00:00Z',
        status: 'approved',
      }})
      .mockImplementationOnce((cmd) => { capturedItem = cmd.params?.Item; return {}; })
      .mockResolvedValueOnce({});

    await app.request('/api/skills/my-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Updated',
        source: 'enterprise',
        created_by: 'attacker@navapbc.com',
        created_at: '2020-01-01T00:00:00Z',
      }),
    });

    expect(capturedItem?.source).toBe('user-submitted');
    expect(capturedItem?.created_by).toBe('user@navapbc.com');
    expect(capturedItem?.created_at).toBe('2026-01-01T00:00:00Z');
  });

  it('resets status to pending when regular user edits own skill', async () => {
    let capturedItem;
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'my-skill', source: 'user-submitted', created_by: 'user@navapbc.com', status: 'approved' }})
      .mockImplementationOnce((cmd) => { capturedItem = cmd.params?.Item; return {}; })
      .mockResolvedValueOnce({});

    await app.request('/api/skills/my-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated', status: 'approved' }),
    });

    expect(capturedItem?.status).toBe('pending');
  });

  it('maintain preserves approved status when editing any skill', async () => {
    let capturedItem;
    mockSend
      .mockResolvedValueOnce({ Item: MAINTAIN_RECORD })
      .mockResolvedValueOnce({ Item: { slug: 'other-skill', source: 'github', created_by: 'other@navapbc.com', status: 'approved' }})
      .mockImplementationOnce((cmd) => { capturedItem = cmd.params?.Item; return {}; })
      .mockResolvedValueOnce({});

    await app.request('/api/skills/other-skill', {
      method: 'PUT',
      headers: { Cookie: makeSessionCookie('maintain@navapbc.com'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['productivity'], category: 'planning' }),
    });

    expect(capturedItem?.status).toBe('approved');
    expect(capturedItem?.tags).toEqual(['productivity']);
    expect(capturedItem?.category).toEqual(['planning']);
    expect(capturedItem?.source).toBe('github');
    expect(capturedItem?.created_by).toBe('other@navapbc.com');
  });
});

describe('POST /api/skills — optional submission fields round-trip', () => {
  it('stores submission fields when provided in submission', async () => {
    let capturedItem;
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockImplementationOnce((cmd) => { capturedItem = cmd.params?.Item; return {}; })
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'nava-skill', name: 'Nava Skill', description: 'desc',
        plugin: 'p', repo: 'org/repo', path: 'SKILL.md',
        author: 'user@navapbc.com', compatibility: ['claude-code'], type: 'skill',
        team: 'Engineering',
        problem: 'Manual reporting took hours',
        impact_type: ['Time saved per use'],
        estimated_impact: 'Saves ~45 min',
        usage_frequency: 'Daily',
        expected_audience: '16+ people / org-wide',
        data_sources: 'Google Docs',
      }),
    });

    expect(res.status).toBe(201);
    expect(capturedItem?.team).toBe('Engineering');
    expect(capturedItem?.problem).toBe('Manual reporting took hours');
    expect(capturedItem?.impact_type).toEqual(['Time saved per use']);
    expect(capturedItem?.estimated_impact).toBe('Saves ~45 min');
    expect(capturedItem?.usage_frequency).toBe('Daily');
    expect(capturedItem?.expected_audience).toBe('16+ people / org-wide');
    expect(capturedItem?.data_sources).toBe('Google Docs');
  });

  it('succeeds without any submission fields (all optional)', async () => {
    mockSend
      .mockResolvedValueOnce({ Item: USER_RECORD })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    const res = await app.request('/api/skills', {
      method: 'POST',
      headers: { Cookie: makeSessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'plain-skill', name: 'Plain Skill', description: 'desc',
        plugin: 'p', repo: 'org/repo', path: 'SKILL.md',
        author: 'user@navapbc.com', compatibility: [], type: 'skill',
      }),
    });

    expect(res.status).toBe(201);
  });
});
