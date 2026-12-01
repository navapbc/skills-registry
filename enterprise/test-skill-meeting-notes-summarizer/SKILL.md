---
name: test-skill-meeting-notes-summarizer
description: >
  Turns meeting notes that the user pastes into the chat into a short
  bulleted list of action items.
version: "1.0"
author: nava-workflows@navapbc.com
author_name: Test Submitter
team: Ops & Automation
sensitive_data: false
problem: Saves time writing up meeting follow-ups.
estimated_impact: 5 minutes
usage_frequency: Weekly
expected_audience: 1-5
impact_type: [Time savings]
compatibility: [Claude.ai]
tags: [test, meetings]
---

# Meeting Notes Summarizer

When the user pastes meeting notes into the chat, read only the text they pasted and reply with a bulleted list of action items. Each item should have an owner (if one is named in the notes) and a due date (if one is mentioned).

Do not read from any files, databases, or other systems. Do not store or send the notes anywhere. If the notes contain no action items, say so.
