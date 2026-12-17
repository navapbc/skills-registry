import { ddb, tables, GetCommand } from '../lib/dynamo.mjs';
import { cachedQueryPartition } from '../lib/partition-cache.mjs';
import { ENTITY_ARCHETYPE } from '../lib/project-reference.mjs';
import {
  RECORD_PROJECT,
  ARCHETYPE_PRIMARY_SLUG,
  ARCHETYPE_ADDITIONAL_SLUG,
  resolveArchetypeValues,
} from '../lib/projects.mjs';
import { RECORD_CONTRACT, PROJECT_NAME_ATTR, PUBLISH_ATTR, isPublished } from '../lib/contracts.mjs';
import {
  RECORD_INITIATIVE,
  RECORD_SEED_META,
  SEED_META_KEY,
  SEED_IN_PROGRESS,
  SEED_COMPLETE,
  SEED_NEVER,
  resolveProject,
  contractsForProject,
} from '../lib/initiatives.mjs';

// NOTE: this read is deliberately NOT capability-gated, matching the Contract
// Explorer and unlike projects.mjs and project-reference.mjs, which both gate on
// `manage:project-reference`. The Initiatives Explorer exists to let any delivery team
// member see what AI work is running and where, and a capability role would be
// assigned to nobody.
//
// It is still authenticated — the auth middleware 401s before any handler runs,
// matching how plugins.mjs leaves its GETs open to any signed-in user.
//
// There is deliberately NO create, update, or delete route. The sync workflow is
// the only write surface, and the API Lambda's IAM grant on this table omits write
// actions (see terraform/lambda.tf, DynamoDBInitiativesRead), so a future write
// route fails against infrastructure rather than succeeding quietly.

/**
 * Fields served for each initiative.
 *
 * An ALLOWLIST, not a spread, and the pairing matters. The sync deliberately uses
 * a DENYLIST — a new sheet column reaches the table automatically so a column is
 * never silently dropped. Composed with a spread here, that would mean a column
 * added to the sheet ships to every signed-in user with no code change and no
 * review. This list is that review step: a new column is invisible to the page
 * until someone adds it here on purpose.
 *
 * `contacts` and `submitted_by` name individuals. They are included on the same
 * basis contracts.mjs includes its three managers — the reader's whole question is
 * often who to ask — and the exposure is identical: Nava staff names on an
 * authenticated internal page.
 *
 * `source_location` is the one v2 column deliberately left off. It is empty on all
 * 46 rows, so serving it would widen the payload to say nothing.
 */
const INITIATIVE_FIELDS = [
  // Required, not cosmetic: every card's href and the detail route's lookup key.
  // Dropping it renders every link as /initiatives/undefined.
  'initiative_id',
  'title',
  // Populated on all 46 rows, unlike `description` at 37. The card blurb reads
  // this one; the detail page shows both.
  'summary',
  'description',
  'practice',
  'exposure',
  'contacts',
  'link',
  'submitted_by',
  // Free text from the sheet (`Jun 25, 2026, 7:00:00 PM`), served as written. The
  // renderer must not parse it as a date — see the note on `status` handling in
  // src/lib/initiatives-render.mjs.
  'timestamp',
  'use_case',
  'ai_governance',
  'tags',
  'status',
  // The sheet's own string. Kept even when it resolves, so the page can name the
  // value that failed when it does not.
  'project',

  'initiative_link',
  'contributors',
  'registered_as_community_practitioner',
  'registered_on_behalf_of_nava',
  'applicable_organization_or_team',
  'summary_or_description',
  'how_to_engage',
  'related_topics',
  'how_to_ask_questions',

  'first_seen_at',
  'last_synced_at',
];

/**
 * Fields carried from a resolved project onto an initiative.
 *
 * A deliberate projection rather than the whole record, and the same one
 * contracts.mjs uses. Initiatives are readable by every signed-in user; the
 * projects table is NOT — it remains `manage:project-reference`-gated, and it
 * carries period-of-performance dates, health links, and vehicle detail this page
 * has no reason to publish. Serving whole project records here would widen a
 * second dataset by side effect, which no decision authorized.
 */
const PROJECT_FIELDS = [
  'project_code',
  // The Confluence space key. The detail page links the project name to its space,
  // so without this in the projection the link points at /wiki/spaces/undefined.
  'project_index_code',
  'project_name',
  'portfolio',
  'agency',
  'program_manager',
  'nava_contract_pp',
  'archetype_primary',
  'archetype_additional',
];

/**
 * Fields carried from a contract that shares this initiative's project.
 *
 * An allowlist for the same reason PROJECT_FIELDS is one, and narrower than
 * CONTRACT_FIELDS in routes/contracts.mjs on purpose: these entries are LINKS, not
 * records. Everything a reader needs here is enough to recognise which contract
 * they are about to open — the Contract Explorer answers the rest, including the
 * posture, which is why `ai_posture` is absent. Resolving a posture id to its
 * label needs the posture partition of the project-reference table, which this
 * route does not read, and a bare id badge would be worse than no badge.
 *
 * No audience is widened: /api/contracts is already open to every signed-in user
 * on the same basis as this route.
 */
const RELATED_CONTRACT_FIELDS = [
  // Required, not cosmetic: the href of every link this section renders.
  'contract_id',
  // The survey's own project string, which is the contract's display name on the
  // Contract Explorer's cards too.
  'project',
  'contract_num',
  'vehicle',
  'customer',
  'agreement_type',
];

/**
 * Fields carried from an archetype record onto a resolved archetype value.
 *
 * The badge needs these four. The record also holds a description and two guidance
 * lists, which no page outside /projects-admin renders yet, so they stay off this
 * payload until one does.
 */
const ARCHETYPE_FIELDS = ['id', 'label', 'color', 'icon'];

const project_summary = (project) =>
  Object.fromEntries(PROJECT_FIELDS.map((f) => [f, project[f] ?? '']));

const archetype_summary = (archetype) =>
  Object.fromEntries(ARCHETYPE_FIELDS.map((f) => [f, archetype[f] ?? '']));

/** Each archetype column's values, paired with the record each one names or null. */
const resolved_archetypes = (project, archetypes) =>
  Object.fromEntries([ARCHETYPE_PRIMARY_SLUG, ARCHETYPE_ADDITIONAL_SLUG].map((column) => [
    column,
    resolveArchetypeValues(project[column], archetypes).map(({ value, archetype }) => ({
      value,
      archetype: archetype ? archetype_summary(archetype) : null,
    })),
  ]));

const contract_summary = (contract) =>
  Object.fromEntries(RELATED_CONTRACT_FIELDS.map((f) => [f, contract[f] ?? '']));

const initiative_payload = (initiative) =>
  Object.fromEntries(
    INITIATIVE_FIELDS.filter((f) => initiative[f] !== undefined).map((f) => [f, initiative[f]]),
  );

/**
 * Describe the last sync run.
 *
 * Three states, mirroring describePopulation in contracts.mjs. Absent metadata
 * means never populated; an in-progress marker means a run wrote initiatives and
 * then died, so the table is mid-flight. Reporting that as complete would vouch
 * for a half-written table.
 */
function describePopulation(item) {
  if (!item) {
    return { state: SEED_NEVER, captured_at: null, row_count: null };
  }
  return {
    state: item.status === SEED_IN_PROGRESS ? SEED_IN_PROGRESS : SEED_COMPLETE,
    captured_at: item.last_run_at ?? null,
    row_count: item.row_count ?? null,
  };
}

export function initiativesRoutes(app) {
  // One endpoint rather than three. 46 records is far below a payload where
  // splitting buys anything, and a single response means the grid, the detail view,
  // and the capture date cannot disagree about how fresh the data is.
  app.get('/api/initiatives', async (c) => {
    try {
      return await serveInitiatives(c);
    } catch (err) {
      // Deliberately different from the projects route, which degrades to empty
      // findings because initiatives are incidental there. Here the page IS the
      // initiatives, so an empty success would be a lie — fail visibly and let the
      // page render its error state.
      console.error('initiatives read failed', err);
      return c.json({ error: 'Initiatives could not be read' }, 500);
    }
  });
}

async function serveInitiatives(c) {
  const table = tables.initiatives();
  const projectsTable = tables.projects();

  // Both are checked, not just the initiatives table. A partial config rollout
  // would otherwise degrade a deliberate 503 into an opaque SDK 500 from
  // `TableName: undefined`.
  if (!table || !projectsTable) {
    return c.json({ error: 'Initiatives are not configured' }, 503);
  }

  const metaResult = await ddb.send(
    new GetCommand({
      TableName: table,
      Key: { record_type: RECORD_SEED_META, initiative_id: SEED_META_KEY },
    }),
  );

  const initiatives = await cachedQueryPartition(table, 'record_type', RECORD_INITIATIVE);

  // Resolved on read, not stored: fixing a project name in the sheet changes the
  // page on the next load rather than waiting for the next sync run. "Next load"
  // now means the next load after the partition cache expires — up to a minute.
  const projects = await cachedQueryPartition(projectsTable, 'record_type', RECORD_PROJECT);

  // The project→contracts join, computed ONLY when the request names one
  // initiative. The grid renders no contracts, so doing this unconditionally would
  // read a whole extra partition on every hub load for data 45 of 46 records never
  // use. The client knows the id before it fetches, so it can ask.
  //
  // `related_contracts` therefore carries FOUR states, and the renderer keys off all
  // four because collapsing any pair makes the page state something it did not learn:
  //
  //   absent  — never asked. Every record of a list request, and any initiative with
  //             no resolved project.
  //   null    — asked, and the read failed. NOT the same as none found.
  //   []      — asked, and no contract on file names this project.
  //   [...]   — the contracts.
  const requestedId = c.req.query('id');
  const target = requestedId
    ? initiatives.find((i) => i.initiative_id === requestedId)
    : undefined;
  // An id matching nothing, or naming an initiative with no project, skips the read
  // entirely: there is no join key, and the page renders no section either way.
  const targetProject = target ? resolveProject(target, projects) : null;

  // `undefined` means the join was never attempted, and is what keeps the key off
  // the payload entirely. Reassigned below to an array on success or to `null` on
  // failure — see the four-state note above the attachment.
  let relatedContracts;
  if (targetProject) {
    // Only the READ is caught. The join below is pure computation over records
    // already in memory, so if it throws that is a bug in this repo, not an
    // infrastructure event — and reporting a bug as "contracts could not be loaded"
    // would hide it behind a message that reads like someone else's outage.
    let contracts;
    try {
      const contractsTable = tables.contracts();
      // An unconfigured table is treated as a failed read rather than a 503, unlike
      // the guard above. The two initiative tables ARE this response; the contracts
      // are one decorative section, and taking the whole record away because a third
      // table is missing costs the reader everything to report a partial outage.
      if (!contractsTable) throw new Error('CONTRACTS_TABLE is not configured');

      // PROJECT_NAME_ATTR is the join key, and leaving it out of the projection
      // makes every contract resolve to nothing. PUBLISH_ATTR is read but never
      // served: a contract the contracts team marked "No" is not linked from here
      // either. The Set drops PROJECT_NAME_ATTR when RELATED_CONTRACT_FIELDS already
      // names it, because DynamoDB rejects a projection naming one path twice.
      //
      // The projection narrows this to six of 30-odd survey columns — ~144KB across
      // 119 items unprojected — buying payload, Lambda memory, and deserialization
      // time. It does NOT buy read capacity: DynamoDB charges a Query on the size of
      // the items it reads, before the projection is applied. Only a secondary index
      // keyed on the join value would cut that, which is not worth an index on a
      // 119-item table. The initiative and project partitions are read unprojected
      // because their records are already consumed in full by the allowlists.
      //
      // The projection is part of the cache key, so this read and the unprojected
      // read /api/contracts makes of the same partition hold separate entries. They
      // must: this one carries six columns and that one carries all of them.
      contracts = await cachedQueryPartition(
        contractsTable, 'record_type', RECORD_CONTRACT,
        [...new Set([...RELATED_CONTRACT_FIELDS, PROJECT_NAME_ATTR, PUBLISH_ATTR])],
      );
    } catch (err) {
      // Deliberately NOT rethrown into the route's 500. This read decorates a page
      // that already has its answer, so a contracts-table incident should cost the
      // section and not the initiative.
      //
      // `null` rather than `[]`, and that distinction is the point: `[]` states that
      // no contract names this project, which a failed read did not establish. The
      // renderer says the contracts could not be loaded instead of inventing an
      // absence.
      console.error('related contracts read failed', err);
      relatedContracts = null;
    }

    // Outside the catch on purpose: a throw here is a defect and should reach the
    // route's 500 rather than be dressed up as a load failure.
    if (contracts) {
      relatedContracts = contractsForProject(targetProject, contracts.filter(isPublished))
        .map(contract_summary);
    }
  }

  // The archetype records, read ONLY for the named initiative, for the same reason
  // as the contracts above: the grid renders no archetype badges. The read is
  // unprojected so it shares a cache entry with /api/projects, which reads the
  // same partition in full.
  //
  // Any failure leaves `archetypes` undefined and `resolved_archetypes` off the
  // payload. The page then shows the sheet's archetype text, which is what it
  // showed before badges existed, so a failed read hides nothing the reader had.
  let archetypes;
  if (targetProject) {
    const referenceTable = tables.projectReference();
    if (referenceTable) {
      try {
        archetypes = await cachedQueryPartition(referenceTable, 'entity_type', ENTITY_ARCHETYPE);
      } catch (err) {
        console.error('archetype read failed', err);
      }
    }
  }

  const resolved = initiatives.map((initiative) => {
    const project = resolveProject(initiative, projects);
    const summary = project ? project_summary(project) : null;
    if (summary && archetypes && initiative === target) {
      summary.resolved_archetypes = resolved_archetypes(project, archetypes);
    }
    return {
      ...initiative_payload(initiative),
      // `!== undefined`, not truthiness: `null` and `[]` are both real answers here
      // and a truthy test would drop the failure state and the empty one alike.
      ...(relatedContracts !== undefined && initiative === target
        ? { related_contracts: relatedContracts }
        : {}),
      // NOT `project`, and this is no longer hypothetical: the v2 sheet HAS a
      // `Project` column, carried as `project` and served above. Spreading a
      // resolved object over that key would replace a card's own string with an
      // object. contracts.mjs learned this the hard way; the sheet has now caught
      // up with the precaution.
      resolved_project: summary,
    };
  });

  return c.json({
    initiatives: resolved,
    population: describePopulation(metaResult.Item),
  });
}
