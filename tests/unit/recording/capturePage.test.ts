import { describe, expect, test } from 'vitest';
import { PageState } from '../../../src/core/recording/capturePage.ts';

describe('the capture page keeps the newest run and pause', () => {
  test('a reacquire of the run that goes on begins the channel there', () => {
    const p = new PageState();
    p.started({ run: 1, offset: 0 });
    expect(p.reacquire('me', { run: 1, offset: 500 })).toBe('begin');
  });

  test('a reacquire that waited behind an open and is older than a resume keeps the resume', () => {
    const p = new PageState();
    p.started({ run: 1, offset: 0 });
    p.pause();
    p.resume({ run: 2, offset: 900 });
    // Asked for with run 1, run after the resume.
    expect(p.reacquire('others', { run: 1, offset: 400 })).toBe('keep');
    expect(p.paused).toBe(false);
  });

  test('a newer reacquire is taken', () => {
    const p = new PageState();
    p.started({ run: 1, offset: 0 });
    expect(p.reacquire('me', { run: 3, offset: 10 })).toBe('begin');
    expect(p.reacquire('others', { run: 2, offset: 10 })).toBe('keep');
  });

  test('pause comes from the page, never from what an old reacquire says', () => {
    const p = new PageState();
    p.started({ run: 1, offset: 0 });
    p.pause();
    p.reacquire('me', { run: 1, offset: 5 });
    expect(p.paused).toBe(true);
    p.resume({ run: 2, offset: 6 });
    p.reacquire('me', { run: 1, offset: 5 });
    expect(p.paused).toBe(false);
  });

  test('after a sleep, a resume opens both channels again, and a reacquire takes its channel off that list', () => {
    const p = new PageState();
    p.started({ run: 1, offset: 0 });
    p.pause();
    p.sleep();
    p.reacquire('me', { run: 1, offset: 5 });
    expect(p.resume({ run: 2, offset: 6 })).toEqual(['others']);
    expect(p.resume({ run: 3, offset: 7 })).toEqual([]);
  });

  test('a resume without a sleep opens nothing', () => {
    const p = new PageState();
    p.started({ run: 1, offset: 0 });
    p.pause();
    expect(p.resume({ run: 2, offset: 1 })).toEqual([]);
  });
});

describe('a session of the system audio alone', () => {
  test('a sleep closes only what it opens, so a resume never opens the microphone', () => {
    const page = new PageState();
    page.started({ run: 0, offset: 0 }, ['others']);
    expect(page.channels).toEqual(['others']);
    page.sleep();
    expect(page.resume({ run: 1, offset: 100 })).toEqual(['others']);
  });

  test('a session that names no channels opens both, as before', () => {
    const page = new PageState();
    page.started({ run: 0, offset: 0 });
    expect(page.channels).toEqual(['me', 'others']);
  });
});

describe('a page that a crash made new learns the session from its reacquire', () => {
  test('the channels a reacquire carries are the only ones a sleep and a resume open again', () => {
    const page = new PageState();
    page.know(['others']);
    expect(page.reacquire('others', { run: 0, offset: 0 })).toBe('begin');
    page.sleep();
    expect(page.reacquire('others', { run: 1, offset: 10 })).toBe('begin');
    expect(page.resume({ run: 2, offset: 20 })).toEqual([]);
    expect(page.channels).toEqual(['others']);
  });

  test('a resume never opens a channel the session does not capture, also one slept before it was told', () => {
    const page = new PageState();
    page.sleep(); // both, before it knew the session
    page.know(['others']);
    expect(page.resume({ run: 1, offset: 5 })).toEqual(['others']);
  });
});
