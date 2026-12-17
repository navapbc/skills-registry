---
name: recurring-meeting-planner
description: >
  Finds the best recurring time for a large optional meeting, like office
  hours or a practice sync, when no single time works for everyone. Give it a
  Google Group, a calendar invite, a Slack channel or a list of people. It
  reads everyone's calendar free/busy (never meeting details), then shows the
  best single time, or the best two or three times that together reach the
  most people. Pick an option, and it lists the dates and holiday conflicts.
  Only if you say yes, it creates the invites, or replaces an existing series
  by deleting its future sessions without notifying guests. It can also
  schedule that change for later. Activates when you ask to find a time for a
  recurring group meeting or to reach more people with office hours.
version: "1.0"
author: joseoyola@navapbc.com
author_name: Jose Oyola-Sepulveda
team: Practice - Product Management
sensitive_data: false
problem: Organizers of large recurring meetings guess at a time. Across many projects, no single time fits everyone, so attendance is thin and the meeting keeps moving. Product AI Office Hours moved three times in seven months. Doing the analysis by hand took over an hour of calendar work for 77 people.
estimated_impact: Replaces 1–2 hours of manual calendar comparison with about 10 minutes. In the pilot, the recommended two-session pattern reached about 91% of a 77-person group, versus 64% for the existing single time.
usage_frequency: Monthly or less
expected_audience: 16+ people
impact_type: [Time saved per use, Faster turnaround / cycle time]
compatibility: [claude-chat, claude-cowork, claude-code]
tags: [scheduling, meeting-planning, calendar]
data_sources: Google Calendar (free/busy; creating events, and deleting an old series' future sessions, only after you confirm); Google Groups membership (Cloud Identity Groups API through gcloud, or a browser members export, downloaded only after you confirm); Slack (user lookup, channel members); optional pasted roster
---

# Recurring meeting planner

Help an organizer pick recurring time(s) for an optional meeting with a large group, where no single time works for everyone. Measure, don't guess: read each person's free/busy, score candidate slots, and let the organizer choose.

**Requires:** the Google Calendar connector. **Optional:** Slack (name → email, channel members), a browser (Google Group members page), gcloud (Groups API, Claude Code only), and code execution to run `scripts/planner.py`.

## Ground rules

- **Free/busy only.** Use `suggest_time` for availability. Never read, quote or store other people's event titles, descriptions or guest lists.
- **Aggregate only.** Results show shares and counts, never "these people can't make it." Per-person data stays in scratch files, which are deleted at the end.
- **Checkpoint before acting.** Nothing is created, sent or deleted until the organizer picks an option and says yes to the exact events.
- **Use the user's existing access.** Don't ask people to share calendars, and don't work around free/busy-only sharing.
- **Be honest about limits.** Results reflect calendars as they look today. Being free doesn't mean someone will attend.

## Step 1 — Intake (one message, with defaults)

Ask all of these at once, offering the defaults in brackets:
1. Who is invited? (a Google Group, an existing invite, a Slack channel, or a list)
2. Hosts who must be free for every session [the user]
3. Mode: one recurring time, or two (or three) alternating times [two, for optional meetings]
4. Cadence [monthly on an nth weekday]; duration [30 min, since longer sessions lower attendance]
5. Time zone for display [the user's]; window of start times [10:00–16:30 in that zone]; days to avoid [none]
6. Sample weeks [the next two full, holiday-free weeks at least 3 weeks out]

Echo the plan back in one line and go ahead unless the user objects.

## Step 2 — Build the attendee list

Follow `references/recipient-sources.md`. In short:
- **Google Group:** in Claude Code, try `gcloud identity groups memberships list --group-email=<group>` first. Otherwise use the browser: the group's Members page, exporting the CSV if the user manages the group (state the filename and ask before downloading). Otherwise ask for a pasted list.
- **Existing invite:** `get_event` attendees. A group address inside the invite has to be expanded as above.
- **Names without emails:** resolve with Slack user search. Don't guess addresses: about 1 in 10 guesses failed in testing.
- Remove the hosts from the audience. Report: listed / resolved / unresolved. Ask whether to continue if more than 10% are unresolved.

## Step 3 — Sample availability

For each person, call `suggest_time` with **only that person**, across the sample weeks: `timeZone` = the display zone, `durationMinutes` = the duration, preferences `{startHour: "07:00", endHour: "21:00", excludeWeekends: true, pageSize: 100}`. Keep `timeSlots` as free intervals.
- **Time zone per person:** take it from the user's roster if there is one. Otherwise call `list_events` on that calendar over a one-minute window at 3:00 am on a Sunday, with `pageSize: 1` and `eventType: ["FOCUS_TIME"]`, and read only `timeZone`. This returns no events, so no titles are exposed. If neither is available, use the display zone and say so.
- **Unreadable calendar** (not found, or no access): record the person as unreadable. Don't score them.
- **Scale:** run calls in parallel batches. In Claude Code, groups over about 40 can go to subagents that write only `email, tz, free intervals` to a scratch file.
- Do the same for each host.

Write the input file described in `scripts/planner.py` (the `score` docstring), with mode and `top: 10`, and include `current` if the meeting already exists.

## Step 4 — Score and show the options (checkpoint)

Run `python3 scripts/planner.py score input.json --md`. Present the result with `references/options-view-template.md`:
- The top options, with reach, each slot's share on its own, complementarity (for two slots), and which options are **tied with the best**. Ties are within sampling noise, so choose among them on other grounds.
- Who each top option serves, by time zone, plus the current slot's share for comparison.
- The scoring method and the limits, briefly (see `references/scoring.md`).

Then ask the user to pick an option, change the constraints and rerun, or stop. Without code execution, follow the method in `references/scoring.md` by hand for small groups only (fewer than about 15 people).

## Step 5 — Expand to dates

For each chosen slot, run `python3 scripts/planner.py dates pattern.json`. Show the first 12 dates, the federal holidays and low-attendance weeks it flags, the RRULE, and the suggested EXDATE.

For monthly patterns, prefer an nth weekday that keeps the sessions about two weeks apart and avoids Monday holidays. The 4th Monday avoids all of them. The 3rd Monday hits MLK Day and Presidents' Day.

## Step 6 — Create or replace invites (only after an explicit yes)

Follow `references/invite-creation.md`. Show every event exactly as it will go out (title, time zone, recurrence, guests, Meet link, description), plus anything that will be deleted, and wait for a clear yes. Then create the events, check them, and report links. Offer to schedule the change for later if the user wants.

## Step 7 — Write-up

Give a short summary the organizer can paste into Slack or a doc: the recommended time(s), reach compared with the current slot, the method in one line, and the limits. Use aggregate numbers only. Delete scratch files that hold per-person data.
