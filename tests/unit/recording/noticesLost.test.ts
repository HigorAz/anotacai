import { describe, expect, test, vi } from 'vitest';
import { CaptureFailed } from '../../../src/core/recording/captureProtocol.ts';
import { createNoticeDesk, NOTICE_LINES, noticeTexts } from '../../../src/core/recording/notices.ts';
import { REQUEST, settled, World } from './fakes.ts';

// The system audio lost for good (its reacquires ran out, session.ts) as the owner hears of it: the real service
// on its fake clock, with the desk listening as the app has it.

vi.setConfig({ testTimeout: 60_000 });

async function world() {
  const w = new World();
  const told: string[] = [];
  const desk = createNoticeDesk({ platform: 'darwin', stopAfterSec: () => 60, notify: (t) => told.push(t) });
  w.service.on((e) => {
    if (e.type === 'change') desk.see(e.status);
  });
  await w.service.start(REQUEST);
  await settled();
  return { w, desk, told };
}

const LOST = noticeTexts('darwin', 60).otherSideLost;

describe('the other side lost', () => {
  test('a second dead stream whose reacquires run out is told once, and shown while it holds', async () => {
    const { w, desk, told } = await world();
    await w.record(1000);
    w.source.health('others', 'ended', 'rebuilt');
    await w.record(1000);
    expect(told).toEqual([]);
    w.reacquireAnswers = 'fail';
    w.source.health('others', 'ended', 'again');
    await w.record(30_000);
    expect(w.service.status().lost).toEqual(['others']);
    expect(told).toEqual([LOST]);
    expect(desk.shown()).toEqual([{ code: 'otherSideLost', text: LOST, actions: [] }]);
    expect(desk.menu()).toEqual([{ label: NOTICE_LINES.otherSideLost }]);
    await w.record(10_000);
    expect(told).toEqual([LOST]);
  });

  test('the same for a stream that ends any other way: one path for every loss', async () => {
    const { w, told } = await world();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.lose('others');
    await w.record(30_000);
    expect(told).toEqual([LOST]);
  });

  test('a refusal says more: the loss of a refused side is not told', async () => {
    const { w, desk, told } = await world();
    await w.record(1000);
    w.reacquireAnswers = 'wait';
    w.source.lose('others');
    for (let i = 0; i < 3; i++) {
      await w.record(4000);
      w.source.reacquireFails('others', new CaptureFailed('denied'));
    }
    await w.record(5000);
    expect(w.service.status()).toMatchObject({ otherSideRefused: true, lost: ['others'] });
    expect(desk.shown().map((n) => n.code)).toEqual(['otherSideRefused']);
    expect(told).toEqual([noticeTexts('darwin', 60).otherSideRefused]);
  });

  test('a lost microphone is not this notice', async () => {
    const { w, told } = await world();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await w.record(30_000);
    expect(w.service.status().lost).toEqual(['me']);
    expect(told).toEqual([]);
  });
});
