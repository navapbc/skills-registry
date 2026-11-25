# Categories — Data Model

How the hub decides which skills belong to a category.

> Status: current as of the featured-skills removal (July 2026). The earlier
> "featured skills" concept (admin-curated per-category spotlight lists, stored as
> synthetic `category::<id>` DynamoDB rows) has been removed — it never reached
> the UI. This also supersedes the category sections of the May-2026 superpowers
> docs (`docs/superpowers/specs/2026-05-30-homepage-category-grid-design.md`,
> `docs/superpowers/plans/2026-05-30-hub-routes-categories.md`), which describe
> the retired `slugs[]` membership model.

---

## In plain terms (no code)

There are **five categories** on the hub — Personal Productivity, Research &
Analyze, Write & Review, Team Automations, Build & Ship.

**Which category is a skill in?**
Each skill can carry multiple category IDs in its `category` field. A skill shows
up under each category it belongs to. Skills with no category remain findable by
search and in the main skills list. Categories are Hub-managed metadata; the
GitHub sync does not assign or overwrite them.

---

## Technical model (for engineers)

Skills and agents live in the **`skills-registry-skills-{env}` DynamoDB table**
(partition key `slug`). Category membership is a **list of category ID strings**
on the `category` attribute of the skill item. New submissions and edits write
arrays; legacy records may still hold a single string or omit the field. The
frontend normalizes those values on read, so migrating existing records is not a
prerequisite. Updating a category through the API converts a legacy string to an
array. API validation checks the value shape but does not restrict IDs to the
current catalog.

Category assignment is editable on the skill edit and submission forms and in
the admin Org-wide tab. The latter covers only `source: enterprise` records.
`scripts/sync-ddb.mjs` leaves category untouched, including under `--force`.
The category list in SKILL.md frontmatter is not imported. There is no automatic
classifier.

The All Skills filter, category tiles and detail pages use membership in the
normalized array. A skill assigned to multiple categories counts in each one.

Category metadata (id, label, subtitle, hero description, accent color, icon,
`browsable`) is defined statically in `src/lib/categories.mjs`, duplicated into
`functions/api/lib/categories.mjs` for the API Lambda, and kept in sync by
`tests/categories-parity.test.mjs`.
