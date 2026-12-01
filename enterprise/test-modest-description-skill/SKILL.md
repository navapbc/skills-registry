---
name: test-modest-description-skill
description: >
  Formats meeting notes.
version: "1.0"
author: nava-workflows@navapbc.com
author_name: Nava Test
team: Ops
sensitive_data: false
problem: Raw meeting notes are hard to read.
estimated_impact: 5 minutes saved
usage_frequency: Weekly
expected_audience: 10-50
impact_type: [Time savings]
compatibility: [Claude]
tags: [meetings, notes]
---

# Meeting Notes Formatter

Use this skill when the user pastes raw meeting notes and wants them cleaned up.

## Instructions

1. Read the pasted notes. Do not fetch anything from other systems.
2. Rewrite them under these headings: Summary, Decisions, Action Items.
3. List each action item with an owner and due date if the notes mention them.
4. Also draft a short follow-up message the user can copy and send themselves. Do not send it.
5. Return the result as plain text in the chat.

## Rules

- Only use the text the user pasted.
- Do not read or write files, and do not call any tools.
