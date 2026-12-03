import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ServiceEvent } from '../../../src/core/recording/service.ts';
import {
  createSessionDir,
  holdSession,
  isHeld,
  isOwnerKept,
  markSession,
  scanSessions,
} from '../../../src/core/recording/sessionDir.ts';
import { createHeld, HELD_DELETED } from '../../../src/main/services/heldService.ts';
import { sweepAudio } from '../../../src/main/services/recoveryService.ts';
import { meta, tempRoot } from '../recording/helpers.ts';

// Final review finding 1: a held session has a way out, Keep or Delete, and only when the owner says so.

const MY_TITLE = 'Planejamento de Integração';

function held(root: string, sessionId: string, over: { finished?: boolean } = {}) {
  const dir = createSessionDir(root, meta({ sessionId, title: MY_TITLE }));
  writeFileSync(join(dir, 'me.pcm'), Buffer.alloc(3200));
  writeFileSync(join(dir, 'others.pcm'), Buffer.alloc(3200));
  writeFileSync(join(dir, 'transcript.jsonl'), '{"channel":"me","start":1,"end":2,"text":"bom dia"}\n');
  writeFileSync(join(dir, 'speakers.json'), '{}');
  writeFileSync(join(dir, 'speakers.wav'), Buffer.alloc(44));
  mkdirSync(join(dir, 'redo'));
  writeFileSync(join(dir, 'redo', 'transcript.jsonl'), '');
  writeFileSync(join(dir, 'live-notes.json'), '{"sessionId":"x","base":"","text":"my notes"}');
  writeFileSync(join(dir, 'meeting.md'), '---\nid: x\n---\n'); // a meeting kept in app data
  if (over.finished !== false) markSession(dir, { finished: true });
  holdSession(dir);
  return dir;
}

function setUp(open: string[] = []) {
  const root = tempRoot();
  const listeners = new Set<(e: ServiceEvent) => void>();
  const calls: string[] = [];
  const told: string[] = [];
  const service = {
    heldDecided: (id: string, choice: string) => calls.push(`decided ${id} ${choice}`) > 0 && false,
    openSessions: () => open,
    on: (l: (e: ServiceEvent) => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
  const h = createHeld({
    root,
    service,
    catchUp: () => void calls.push('catch up'),
    emptyTranscript: async (id) => void calls.push(`empty ${id}`),
    notify: (text) => void told.push(text),
    changed: () => void calls.push('changed'),
    log: () => {},
    timeZone: 'America/Sao_Paulo',
  });
  const end = (sessionId: string) => {
    for (const l of listeners)
      l({
        type: 'ended',
        meta: { ...meta({ sessionId }), finished: true },
        held: true,
      });
  };
  return { root, h, calls, told, end };
}

test('the held sessions are listed, with their title and start, and nothing else is', () => {
  const w = setUp();
  held(w.root, 's-held');
  createSessionDir(w.root, meta({ sessionId: 's-free' }));
  const item = { sessionId: 's-held', startedAt: '2026-11-24T15:00:00-03:00', title: MY_TITLE };
  expect(w.h.list()).toEqual([item]);
  expect(w.h.shown()).toEqual([]); // the tray's copy is read again when one ends held
  w.end('s-held');
  expect(w.h.shown()).toEqual([item]);
});

test('nothing happens to a held session by itself: listing it changes nothing, and retention never sweeps it', () => {
  const w = setUp();
  const dir = held(w.root, 's-held');
  markSession(dir, { transcribed: true }); // even one that looks done
  w.h.list();
  const gone = sweepAudio({
    root: w.root,
    clockFile: join(w.root, 'clock.json'),
    now: new Date('2030-01-01T00:00:00Z'),
    keepDays: 'delete-after-transcript',
    open: [],
  });
  expect(gone).toEqual([]);
  expect(existsSync(join(dir, 'me.pcm'))).toBe(true);
  expect(isHeld(dir)).toBe(true);
  expect(w.calls).toEqual([]);
});

test('Keep lifts the hold and catches the session up, so it is transcribed through the one finish path', async () => {
  const w = setUp();
  const dir = held(w.root, 's-held');
  expect(await w.h.decide('s-held', 'keep')).toBe(true);
  expect(isHeld(dir)).toBe(false);
  expect(isOwnerKept(dir)).toBe(true); // its summary is then an offer, and it is in the digest
  expect(w.calls).toEqual(['decided s-held keep', 'catch up', 'changed']);
  const [found] = scanSessions(w.root).sessions;
  expect(found).toMatchObject({ finished: true, transcribed: false });
  expect(found?.held).toBeUndefined();
  expect(existsSync(join(dir, 'me.pcm'))).toBe(true);
  expect(w.h.list()).toEqual([]);
});

test('Delete removes the audio and the journal, keeps the notes, leaves the Transcript empty and tells the owner', async () => {
  const w = setUp();
  const dir = held(w.root, 's-held');
  expect(await w.h.decide('s-held', 'delete')).toBe(true);
  expect(readdirSync(dir).toSorted()).toEqual(
    ['gaps.jsonl', 'live-notes.json', 'meeting.md', 'session.json']
      .filter((f) => existsSync(join(dir, f)))
      .toSorted(),
  );
  for (const f of ['me.pcm', 'others.pcm', 'transcript.jsonl', 'speakers.json', 'speakers.wav', 'redo'])
    expect(existsSync(join(dir, f)), f).toBe(false);
  expect(readFileSync(join(dir, 'live-notes.json'), 'utf8')).toContain('my notes');
  // A meeting kept in app data can hold the owner's only copy of their notes: it stays.
  expect(existsSync(join(dir, 'meeting.md'))).toBe(true);
  expect(isHeld(dir)).toBe(false);
  // Nothing is made of it any more: no catch-up, no recovery, no retention.
  expect(scanSessions(w.root).sessions[0]).toMatchObject({ finished: true, transcribed: true });
  expect(w.calls).toEqual(['decided s-held delete', 'empty s-held', 'changed']);
  expect(w.told).toEqual([HELD_DELETED]);
  expect(HELD_DELETED).not.toContain(MY_TITLE);
  expect(w.h.list()).toEqual([]);
});

test('a session that is still being written is decided when it ends', async () => {
  const w = setUp(['s-held']);
  const dir = held(w.root, 's-held', { finished: false });
  expect(await w.h.decide('s-held', 'keep')).toBe(true);
  expect(w.calls).toEqual(['decided s-held keep', 'changed']);
  expect(isHeld(dir)).toBe(true);
  expect(w.h.list()).toEqual([]); // decided: the tray no longer offers it
  w.end('s-held');
  await new Promise((r) => setTimeout(r, 0));
  expect(isHeld(dir)).toBe(false);
  // The end of a held session is told to the tray, then the choice is carried out.
  expect(w.calls).toEqual(['decided s-held keep', 'changed', 'changed', 'catch up', 'changed']);
});

test('a session that is not held, or not there, is refused', async () => {
  const w = setUp();
  createSessionDir(w.root, meta({ sessionId: 's-free' }));
  expect(await w.h.decide('s-free', 'delete')).toBe(false);
  expect(await w.h.decide('../x', 'delete')).toBe(false);
  expect(existsSync(join(w.root, 's-free', 'session.json'))).toBe(true);
  expect(w.calls).toEqual([]);
});
