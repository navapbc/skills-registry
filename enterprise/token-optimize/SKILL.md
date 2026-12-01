---
name: token-optimize
description: >
  Reviews a Claude skill (or several) for token waste and recommends how to
  make it cheaper to run without changing what it does. It asks which skills
  to review (attach a file, paste it, or pick from My Skills), estimates the
  token cost of each part, and returns a ranked list of fixes, such as
  trimming long descriptions, cutting repeated rules, and limiting how much
  data the skill pulls in. It changes nothing until you choose which fixes to
  apply. Triggered by "token audit," "optimize this skill," "why is this
  skill expensive," or "slim down my skill."
version: "1.0"
author: nava-workflows@navapbc.com
author_name: Operations and Automation
team: Operations and Automation
sensitive_data: false
problem: "Skills that get reused daily carry hidden costs: long descriptions load into every chat, and some instructions pull in far more data than needed. There was no easy way for skill owners to see where a skill wastes tokens or how to fix it safely. This gives them a quick review and specific fixes. It also flags reliability issues that cause rework, like scheduled skills that stall waiting for approvals."
estimated_impact: Cuts a skill's per-use token cost. In testing, anywhere from 5-25%
usage_frequency: Monthly or less
expected_audience: 6-15 people
impact_type: [Cost avoidance (fewer tools, vendor hours, etc.), Increased output volume or consistency]
compatibility: [claude-chat, claude-cowork, claude-code]
tags: [skill-optimization, cost-reduction, skill-review]
---

# Token Optimize

Find where a skill wastes tokens and recommend fixes. The goal is lower cost per *completed* task, not just fewer tokens per run: a slimmed skill that needs extra correction rounds costs more than the original.

**Recommend first. Do not rewrite anything until the user picks which fixes to apply.**

## Step 1: Ask which skills to review

Before doing anything, ask the user which skills to review and where they are. Offer the options in one question, for example: attach or paste a SKILL.md, upload a zip or folder, point to skills installed in their account (My Skills), or name skills from a shared library or Hub. If they pick installed skills, list what you can find and confirm the selection before reading. Don't guess or scan everything unasked.

## Step 2: Measure

Copy each skill to a writable location and run `python scripts/measure.py <path>`. It reports approximate tokens for metadata, body, and references, and flags common waste. If you can't run it, estimate at ~4 characters per token.

## Step 3: Audit

Read the whole skill and note what each section is for before judging it. Check these layers, in order of leverage:

**1. Always-on metadata.** Every installed skill's name and description loads in every conversation. Target: description under ~80 words, keeping what it does and its 5-8 most distinctive triggers.

**2. Body on trigger.** Target under ~300 lines, ceiling 500.
- Cut: explanations of things Claude already knows, rules stated twice, ALL-CAPS emphasis (one sentence of *why* works better), more than 2 examples of one pattern, preamble and history.
- Move out: branches used in under ~30% of runs go to `references/` with a one-line pointer; deterministic logic (parsing, formatting, validation, calculations) goes to `scripts/`, which execute without loading into context.
- Prefer deleting over rephrasing; rephrasing rarely saves more than 10%.

**3. Runtime reads.** Often the biggest hidden cost.
- Fetch the narrowest slice: date ranges, limits, specific fields or sections.
- Write large tool or connector results to a file and query that, rather than loading them whole. Oversized outputs also fail outright when they hit size limits.
- Batch tool calls; search before fetch; don't re-read files already in context.

**4. Failure and retry cost.**
- Preflight: if the skill depends on a connector, command, or file access, it should check access once at the start and stop with a clear message if blocked, instead of retrying.
- Scheduled or unattended skills must not depend on steps that need user approval; nobody is there to approve, so the run fails.
- Recurring skills should fetch only what changed since the last run where possible.

**5. Model and effort fit.** Rote work (formatting, status reports, syncs) may not need the top model or high effort. Recommend a lighter setting where it fits, but present it as advice: check whether the skill's environment lets it set its own model before promising it.

**6. Output.** Specify length and structure; remove instructions to echo or restate inputs; keep one verification step only where accuracy matters.

**Never cut:** the parts that define good output (acceptance criteria, output spec, input requirements), since removing them causes redos. Also keep safety, privacy, and compliance rules; approval gates before sending or posting; and org-specific facts Claude can't infer (field names, IDs, thresholds, rubrics). When unsure, keep it and flag it.

## Step 4: Recommend

Present recommendations only. Use this format:

```
## Token audit: <skill-name>

| Layer | Now | After fixes | Saved |
|---|---|---|---|
| Metadata (always on) | | | |
| Body (per use) | | | |
| References (on demand) | | | |
| Est. runtime reads (per run) | | | |

**Recommended fixes, ranked by savings**
1. <fix> (~N tokens): <why it's safe>
...

**Reliability fixes** (preflight, unattended-run, oversized outputs), if any
**Behavior risk:** <none / what to watch>
**Kept deliberately:** <things that look cuttable but aren't>
```

Then ask which fixes to apply: all, some by number, or none.

## Step 5: Apply (only after the user chooses)

Rewrite the skill with the chosen fixes only, keeping its original name. Run the original and the new version on one realistic prompt (two if it has branches) and report any difference honestly; if you can't run both, say the rewrite is unverified. Deliver the files, and package with the skill-creator's `package_skill` script if the user wants an installable `.skill`.

## Reviewing several skills

Rank by `always-on tokens + (body tokens x expected uses)`, and weight scheduled or daily skills higher, since they pay their cost every run. If usage is unknown, ask once or assume equal use and say so. Start with the top 3-5, and with skill types that cost the most per use (document, design, and code generation tend to). List library-wide description trims separately as a quick batch.
