import { randomUUID } from 'crypto';
import { ddb, tables, GetCommand, PutCommand, UpdateCommand, DeleteCommand, ScanCommand, BatchGetCommand } from '../lib/dynamo.mjs';
import { can, atLeast } from '../lib/permissions.mjs';
import { writeAudit } from '../lib/audit.mjs';
import { normalizeCategoryValue } from '../lib/categories.mjs';

const REQUIRED_FIELDS = ['slug', 'name', 'description', 'plugin', 'repo', 'path', 'author', 'compatibility', 'type'];

export function skillsRoutes(app) {
  app.get('/api/skills', async (c) => {
    const user = c.get('user');
    const { type, plugin, slugs: slugsParam } = c.req.query();

    let items;

    if (slugsParam) {
      // Fast path: BatchGetItem for specific slugs (used by category grid)
      // DynamoDB BatchGetItem limit is 100 keys per call
      const slugList = slugsParam.split(',').map(s => s.trim()).filter(Boolean).slice(0, 100);
      const result = await ddb.send(new BatchGetCommand({
        RequestItems: {
          [tables.skills()]: {
            Keys: slugList.map(slug => ({ slug })),
          },
        },
      }));
      items = result.Responses?.[tables.skills()] ?? [];
    } else {
      // Full scan — paginate through all pages (DynamoDB Scan returns ≤1MB per call)
      items = [];
      let lastKey;
      do {
        const page = await ddb.send(new ScanCommand({
          TableName: tables.skills(),
          ...(lastKey && { ExclusiveStartKey: lastKey }),
        }));
        items.push(...(page.Items ?? []));
        lastKey = page.LastEvaluatedKey;
      } while (lastKey);
    }

    if (type) items = items.filter((s) => s.type === type);
    if (plugin) items = items.filter((s) => s.plugin === plugin);

    // Exclude hidden skills unconditionally — the /api/skills response is cached by
    // CloudFront without the session cookie in the cache key, so one cached response
    // is shared by all users. Including hidden skills for admins would leak them to
    // everyone via that shared cache. Admins use /api/admin/skills for the full list.
    const visible = items.filter((s) => s.visibility !== 'hidden' && can(user, 'read:skill', s));
    return c.json({ skills: visible });
  });

  app.get('/api/skills/:slug', async (c) => {
    const user = c.get('user');
    const { slug } = c.req.param();

    const result = await ddb.send(new GetCommand({ TableName: tables.skills(), Key: { slug } }));
    if (!result.Item) return c.json({ error: 'Not found' }, 404);
    // Block hidden skills on the public endpoint regardless of role — same cache-safety
    // reason as the list endpoint. Admins use /api/admin/skills/:slug.
    if (result.Item.visibility === 'hidden' || !can(user, 'read:skill', result.Item)) return c.json({ error: 'Forbidden' }, 403);

    return c.json(result.Item);
  });

  app.post('/api/skills', async (c) => {
    const user = c.get('user');
    const body = await c.req.json().catch(() => null);
    if (!body) return c.json({ error: 'Invalid JSON' }, 400);

    const missing = REQUIRED_FIELDS.filter((f) => body[f] === undefined || body[f] === '');
    if (missing.length) return c.json({ error: `Missing fields: ${missing.join(', ')}` }, 400);
    const category = normalizeCategoryValue(body.category);
    if (category === null) return c.json({ error: 'category must be a string or an array of nonempty strings' }, 400);

    const now = new Date().toISOString();
    const skill = {
      ...body,
      status: atLeast(user, 'maintain') ? 'approved' : 'pending',
      visibility: body.visibility ?? 'public',
      source: 'user-submitted',
      created_by: user.user_id,
      created_at: now,
      updated_at: now,
      version: body.version ?? '1.0.0',
      sensitive_data: body.sensitive_data ?? false,
      content: body.content ?? '',
      tags: body.tags ?? [],
      category,
      last_updated: now,
    };

    await ddb.send(new PutCommand({ TableName: tables.skills(), Item: skill }));
    await writeAudit(user, 'created', 'skill', skill.slug);
    return c.json(skill, 201);
  });

  app.put('/api/skills/:slug', async (c) => {
    const user = c.get('user');
    const { slug } = c.req.param();

    const existing = await ddb.send(new GetCommand({ TableName: tables.skills(), Key: { slug } }));
    if (!existing.Item) return c.json({ error: 'Not found' }, 404);
    if (!can(user, 'edit:any-skill') && !can(user, 'update:skill', existing.Item)) {
      return c.json({ error: 'Forbidden' }, 403);
    }

    const body = await c.req.json().catch(() => null);
    if (!body) return c.json({ error: 'Invalid JSON' }, 400);
    const category = body.category === undefined ? undefined : normalizeCategoryValue(body.category);
    if (category === null) return c.json({ error: 'category must be a string or an array of nonempty strings' }, 400);

    const now = new Date().toISOString();
    const updated = {
      ...existing.Item,
      ...body,
      // Provenance fields — never overwriteable via API, always preserved from existing record
      slug,
      source: existing.Item.source,
      created_by: existing.Item.created_by,
      created_at: existing.Item.created_at,
      updated_at: now,
      updated_by: user.user_id,
      status: atLeast(user, 'maintain') ? (body.status ?? existing.Item.status) : 'pending',
      tags: body.tags ?? existing.Item.tags ?? [],
      ...(category !== undefined && { category }),
    };

    await ddb.send(new PutCommand({ TableName: tables.skills(), Item: updated }));
    await writeAudit(user, 'updated', 'skill', slug);
    return c.json(updated);
  });

  app.delete('/api/skills/:slug', async (c) => {
    const user = c.get('user');
    const { slug } = c.req.param();

    const existing = await ddb.send(new GetCommand({ TableName: tables.skills(), Key: { slug } }));
    if (!existing.Item) return c.json({ error: 'Not found' }, 404);
    if (!can(user, 'delete:skill')) return c.json({ error: 'Forbidden' }, 403);

    await ddb.send(new DeleteCommand({ TableName: tables.skills(), Key: { slug } }));
    await writeAudit(user, 'deleted', 'skill', slug);
    return c.json({ deleted: slug });
  });

  app.post('/api/skills/:slug/approve', async (c) => {
    const user = c.get('user');
    if (!can(user, 'approve:skill')) return c.json({ error: 'Forbidden' }, 403);

    const { slug } = c.req.param();
    const existing = await ddb.send(new GetCommand({ TableName: tables.skills(), Key: { slug } }));
    if (!existing.Item) return c.json({ error: 'Not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const now = new Date().toISOString();
    const result = await ddb.send(
      new UpdateCommand({
        TableName: tables.skills(),
        Key: { slug },
        UpdateExpression: 'SET #status = :approved, visibility = :vis, updated_at = :now, approved_by = :by',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':approved': 'approved',
          ':vis': body.visibility ?? existing.Item.visibility ?? 'public',
          ':now': now,
          ':by': user.user_id,
        },
        ReturnValues: 'ALL_NEW',
      })
    );

    await writeAudit(user, 'approved', 'skill', slug);
    return c.json(result.Attributes);
  });

  app.post('/api/skills/:slug/reject', async (c) => {
    const user = c.get('user');
    if (!can(user, 'reject:skill')) return c.json({ error: 'Forbidden' }, 403);

    const { slug } = c.req.param();
    const existing = await ddb.send(new GetCommand({ TableName: tables.skills(), Key: { slug } }));
    if (!existing.Item) return c.json({ error: 'Not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const now = new Date().toISOString();
    const result = await ddb.send(
      new UpdateCommand({
        TableName: tables.skills(),
        Key: { slug },
        UpdateExpression: 'SET #status = :rejected, rejection_reason = :reason, updated_at = :now, rejected_by = :by',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':rejected': 'rejected',
          ':reason': body.reason ?? '',
          ':now': now,
          ':by': user.user_id,
        },
        ReturnValues: 'ALL_NEW',
      })
    );

    await writeAudit(user, 'rejected', 'skill', slug, { reason: body.reason });
    return c.json(result.Attributes);
  });
}
