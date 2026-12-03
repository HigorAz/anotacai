import type { MeetingFront } from '../../../../src/shared/types.ts';

export const FRONT: MeetingFront = {
  id: 'uid-1:2026-11-24T18:00:00Z',
  title: 'Client Cadence',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:31:10-03:00',
  source: 'calendar',
  organizer: { name: 'Ana Souza', email: 'ana@example.com' },
  attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }, { name: 'Bruno Lima' }],
  join_url: 'https://meet.example.com/abc?x=1#top',
  platform: 'teams',
  languages: ['pt', 'en'],
  speakers: ['Me', 'Ana Souza', 'Speaker 3'],
  summary: 'pending',
  calendar_event_id: 'AAMk=1',
  series_id: 'series-1',
};

/** A file the owner has been editing: unknown keys, comments, odd spacing, quoting, own headings. */
export const EDITED = `---
# my own comment
tags: [client,  "weekly"]   # keep the two spaces
id: 'uid-1:2026-11-24T18:00:00Z'
title: "Client Cadence"  # renamed by me
start: 2026-11-24T15:00:00-03:00
source: calendar
rating: 007
organizer: # the host
  name: Ana Souza
  phone: 0055
  # under the organizer
attendees:
- name: Ana Souza   # host
  email: ana@example.com
  role: 'Sponsor'
# between two people
- {name: Bruno Lima,  email: bruno@example.com}
# after the list
languages: [pt]
speakers: []
summary: off
notes: |
  a block

  of text

flag: yes
# last comment
---

Free text before any heading.

## Summary
<!-- anotacai:summary -->
old summary
<!-- /anotacai:summary -->

## Decisions
My heading, with a anotacai:transcript mention and <!-- a comment -->.

## Action items
<!-- anotacai:action-items -->
- [ ] old item
<!-- /anotacai:action-items -->

## My notes

notes with trailing spaces   

\tand a tab

## Transcript notes
Not the transcript.

## Transcript
<!-- anotacai:transcript -->
[15:00:01] Me: old
<!-- /anotacai:transcript -->
text after the end, no newline`;
