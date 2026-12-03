import { describe, expect, test } from 'vitest';
import {
  allowCapturePermission,
  isCapturePage,
  SYSTEM_AUDIO_REQUEST,
} from '../../../src/core/recording/capturePermission.ts';
import { parseCaptureCommand, parseCaptureMessage } from '../../../src/core/recording/captureProtocol.ts';

const at = { run: 2, offset: 16_000 };

describe('messages from the capture window', () => {
  test('each kind is taken as it is', () => {
    const pcm = new Int16Array([1, -2, 3]);
    expect(parseCaptureMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    const chunk = parseCaptureMessage({ type: 'pcm', channel: 'others', at, pcm });
    expect(chunk).toEqual({ type: 'pcm', channel: 'others', at, pcm });
    expect(chunk?.type === 'pcm' && chunk.pcm).toBe(pcm);
    expect(parseCaptureMessage({ type: 'ended', channel: 'me' })).toEqual({ type: 'ended', channel: 'me' });
    expect(parseCaptureMessage({ type: 'answer', id: 3, ok: true })).toEqual({
      type: 'answer',
      id: 3,
      ok: true,
    });
    expect(parseCaptureMessage({ type: 'answer', id: 3, ok: false, code: 'denied' })).toEqual({
      type: 'answer',
      id: 3,
      ok: false,
      code: 'denied',
    });
  });

  test.each([
    ['nothing', undefined],
    ['a string', 'pcm'],
    ['an unknown kind', { type: 'level' }],
    ['samples as numbers', { type: 'pcm', channel: 'me', at, pcm: [1, 2] }],
    ['samples of floats', { type: 'pcm', channel: 'me', at, pcm: new Float32Array(3) }],
    ['no samples', { type: 'pcm', channel: 'me', at, pcm: new Int16Array(0) }],
    ['over a second', { type: 'pcm', channel: 'me', at, pcm: new Int16Array(16_001) }],
    ['a third channel', { type: 'pcm', channel: 'both', at, pcm: new Int16Array(3) }],
    ['a negative offset', { type: 'pcm', channel: 'me', at: { run: 0, offset: -1 }, pcm: new Int16Array(3) }],
    ['a broken offset', { type: 'pcm', channel: 'me', at: { run: 0, offset: 1.5 }, pcm: new Int16Array(3) }],
    ['no run', { type: 'pcm', channel: 'me', at: { offset: 1 }, pcm: new Int16Array(3) }],
    ['an end of nothing', { type: 'ended' }],
    ['an answer without id', { type: 'answer', ok: true }],
    ['a failure without code', { type: 'answer', id: 1, ok: false }],
    ['a failure with words', { type: 'answer', id: 1, ok: false, code: 'Permission denied by /Users/x' }],
    ['an answer that is neither', { type: 'answer', id: 1, ok: 'yes' }],
  ])('%s is dropped', (_, raw) => {
    expect(parseCaptureMessage(raw)).toBeUndefined();
  });

  test('exactly a second is a chunk', () => {
    expect(
      parseCaptureMessage({ type: 'pcm', channel: 'me', at, pcm: new Int16Array(16_000) }),
    ).toBeDefined();
  });
});

describe('commands to the capture window', () => {
  test('each kind is taken as it is', () => {
    expect(parseCaptureCommand({ type: 'start', id: 1, at })).toEqual({ type: 'start', id: 1, at });
    // A video's sound: the system audio alone.
    expect(parseCaptureCommand({ type: 'start', id: 1, at, channels: ['others'] })).toEqual({
      type: 'start',
      id: 1,
      at,
      channels: ['others'],
    });
    expect(parseCaptureCommand({ type: 'pause', id: 2 })).toEqual({ type: 'pause', id: 2 });
    expect(parseCaptureCommand({ type: 'stop', id: 3 })).toEqual({ type: 'stop', id: 3 });
    expect(parseCaptureCommand({ type: 'resume', at })).toEqual({ type: 'resume', at });
    const reacquire = { type: 'reacquire', id: 4, channel: 'me', at, held: true };
    expect(parseCaptureCommand(reacquire)).toEqual(reacquire);
    // The session's channels, for a page that a crash made new and never had a start.
    const told = { type: 'reacquire', id: 5, channel: 'others', at, held: false, channels: ['others'] };
    expect(parseCaptureCommand(told)).toEqual(told);
  });

  test.each([
    ['nothing', null],
    ['a start without a place', { type: 'start', id: 1 }],
    ['a start of no channel', { type: 'start', id: 1, at, channels: [] }],
    ['a start of a channel twice', { type: 'start', id: 1, at, channels: ['others', 'others'] }],
    ['a start of an unknown channel', { type: 'start', id: 1, at, channels: ['screen'] }],
    ['a start whose channels are no list', { type: 'start', id: 1, at, channels: 'others' }],
    ['a pause without id', { type: 'pause' }],
    ['a reacquire of no channel', { type: 'reacquire', id: 4, at, held: false }],
    [
      'a reacquire of a channel its session does not have',
      { type: 'reacquire', id: 4, channel: 'me', at, held: false, channels: ['others'] },
    ],
    [
      'a reacquire of channels that are no list',
      { type: 'reacquire', id: 4, channel: 'others', at, held: false, channels: 'others' },
    ],
    ['a reacquire that does not say if it is held', { type: 'reacquire', id: 4, channel: 'me', at }],
    ['something else', { type: 'eval', code: '1' }],
  ])('%s is refused', (_, raw) => {
    expect(parseCaptureCommand(raw)).toBeUndefined();
  });
});

describe('the chosen microphone, by its name', () => {
  const HEADSET = 'Jabra Evolve2 65 (0b0e:24c8)';

  test('a start and a reacquire may carry it', () => {
    expect(parseCaptureCommand({ type: 'start', id: 1, at, microphone: HEADSET })).toEqual({
      type: 'start',
      id: 1,
      at,
      microphone: HEADSET,
    });
    expect(parseCaptureCommand({ type: 'start', id: 1, at, channels: ['me'], microphone: HEADSET })).toEqual({
      type: 'start',
      id: 1,
      at,
      channels: ['me'],
      microphone: HEADSET,
    });
    expect(
      parseCaptureCommand({ type: 'reacquire', id: 2, channel: 'me', at, held: false, microphone: HEADSET }),
    ).toEqual({ type: 'reacquire', id: 2, channel: 'me', at, held: false, microphone: HEADSET });
    expect(
      parseCaptureCommand({
        type: 'reacquire',
        id: 2,
        channel: 'me',
        at,
        held: true,
        channels: ['me', 'others'],
        microphone: HEADSET,
      }),
    ).toEqual({
      type: 'reacquire',
      id: 2,
      channel: 'me',
      at,
      held: true,
      channels: ['me', 'others'],
      microphone: HEADSET,
    });
  });

  test.each([[''], ['M'.repeat(201)], [7], [null], [['Jabra']]])(
    'a name that is not one refuses the whole command: %j',
    (microphone) => {
      expect(parseCaptureCommand({ type: 'start', id: 1, at, microphone })).toBeUndefined();
      expect(
        parseCaptureCommand({ type: 'reacquire', id: 2, channel: 'me', at, held: false, microphone }),
      ).toBeUndefined();
    },
  );

  test('the window is asked for the names, and answers with them', () => {
    expect(parseCaptureCommand({ type: 'devices', id: 4 })).toEqual({ type: 'devices', id: 4 });
    expect(parseCaptureCommand({ type: 'devices' })).toBeUndefined();
    // hold: the window may open the system microphone for the moment of the look. Only when the owner asked.
    expect(parseCaptureCommand({ type: 'devices', id: 4, hold: true })).toEqual({
      type: 'devices',
      id: 4,
      hold: true,
    });
    expect(parseCaptureCommand({ type: 'devices', id: 4, hold: false })).toBeUndefined();
    expect(parseCaptureCommand({ type: 'devices', id: 4, hold: 'yes' })).toBeUndefined();
    expect(parseCaptureMessage({ type: 'devices', id: 4, names: [HEADSET, 'Built-in'] })).toEqual({
      type: 'devices',
      id: 4,
      names: [HEADSET, 'Built-in'],
    });
    expect(parseCaptureMessage({ type: 'devices', id: 4, names: [] })).toEqual({
      type: 'devices',
      id: 4,
      names: [],
    });
  });

  test.each([
    ['no id', { type: 'devices', names: [] }],
    ['no names', { type: 'devices', id: 4 }],
    ['a name that is not text', { type: 'devices', id: 4, names: [HEADSET, 7] }],
    ['an empty name', { type: 'devices', id: 4, names: [''] }],
    ['a name too long', { type: 'devices', id: 4, names: ['M'.repeat(201)] }],
    ['more names than a list takes', { type: 'devices', id: 4, names: Array(65).fill('m') }],
  ])('names of the wrong shape are dropped: %s', (_what, message) => {
    expect(parseCaptureMessage(message)).toBeUndefined();
  });

  test('the window says whether the microphone it opened is the chosen one', () => {
    expect(parseCaptureMessage({ type: 'microphone', chosen: true })).toEqual({
      type: 'microphone',
      chosen: true,
    });
    expect(parseCaptureMessage({ type: 'microphone', chosen: false })).toEqual({
      type: 'microphone',
      chosen: false,
    });
    expect(parseCaptureMessage({ type: 'microphone' })).toBeUndefined();
    expect(parseCaptureMessage({ type: 'microphone', chosen: 'yes' })).toBeUndefined();
  });
});

describe("the capture session's permissions", () => {
  const page =
    'file:///Applications/Anotacai.app/Contents/Resources/app.asar/out/renderer/capture/index.html';
  const ask = (over: object) => ({ permission: 'media', url: page, mainFrame: true, ...over });

  test('the capture page may have the microphone', () => {
    expect(allowCapturePermission(ask({ mediaTypes: ['audio'] }), page)).toBe(true);
    expect(allowCapturePermission(ask({ mediaType: 'audio' }), page)).toBe(true);
    expect(allowCapturePermission(ask({ url: `${page}?x=1#y`, mediaTypes: ['audio'] }), page)).toBe(true);
  });

  test('video is refused, also together with audio', () => {
    expect(allowCapturePermission(ask({ mediaTypes: ['video'] }), page)).toBe(false);
    expect(allowCapturePermission(ask({ mediaTypes: ['audio', 'video'] }), page)).toBe(false);
    expect(allowCapturePermission(ask({ mediaType: 'video' }), page)).toBe(false);
    expect(allowCapturePermission(ask({ mediaTypes: [] }), page)).toBe(false);
    expect(allowCapturePermission(ask({ mediaType: 'unknown' }), page)).toBe(false);
    expect(allowCapturePermission(ask({}), page)).toBe(false);
  });

  test('another window, page or frame is refused', () => {
    const popover = page.replace('capture/index.html', 'popover/index.html');
    expect(allowCapturePermission(ask({ url: popover, mediaTypes: ['audio'] }), page)).toBe(false);
    expect(allowCapturePermission(ask({ url: 'https://example.com/', mediaTypes: ['audio'] }), page)).toBe(
      false,
    );
    expect(allowCapturePermission(ask({ url: 'not a url', mediaTypes: ['audio'] }), page)).toBe(false);
    expect(allowCapturePermission(ask({ mainFrame: false, mediaTypes: ['audio'] }), page)).toBe(false);
    const http = page.replace('file://', 'http://localhost');
    expect(allowCapturePermission(ask({ url: http, mediaTypes: ['audio'] }), http)).toBe(false);
  });

  test.each(['notifications', 'geolocation', 'clipboard-read', 'openExternal'])(
    '%s is refused',
    (permission) => {
      expect(allowCapturePermission(ask({ permission, mediaTypes: ['audio'] }), page)).toBe(false);
    },
  );

  // The page's getDisplayMedia(SYSTEM_AUDIO_REQUEST), as Electron 45.4.1 asks for it (measured 2026-11-26 with a
  // probe): display capture, with the kinds the page named, audio alone. Video is never allowed: the display media
  // handler gives none (Electron refuses an answer without the video that was asked for), and the old desktop
  // capture of getUserMedia, which skips that handler, asks for audio and video to get the screen.
  const display = (over: object) => ask({ permission: 'display-capture', mediaTypes: ['audio'], ...over });

  test('the page asks for the system audio alone', () => {
    expect(SYSTEM_AUDIO_REQUEST).toEqual({ audio: true, video: false });
  });

  test('the capture page may have the system audio, which comes as display capture of audio alone', () => {
    expect(allowCapturePermission(display({}), page)).toBe(true);
    expect(allowCapturePermission(display({ url: `${page}?audio=tone` }), page)).toBe(true);
  });

  test('display capture with video, without audio, of another kind, or for anyone else is refused', () => {
    const popover = page.replace('capture/index.html', 'popover/index.html');
    expect(allowCapturePermission(display({ mediaTypes: ['audio', 'video'] }), page)).toBe(false);
    expect(allowCapturePermission(display({ mediaTypes: ['video'] }), page)).toBe(false);
    expect(allowCapturePermission(display({ mediaTypes: [] }), page)).toBe(false);
    expect(allowCapturePermission(display({ mediaTypes: ['audio', 'audio'] }), page)).toBe(false);
    expect(allowCapturePermission(display({ mediaTypes: ['audio', 'unknown'] }), page)).toBe(false);
    expect(allowCapturePermission(display({ mediaTypes: undefined, mediaType: 'audio' }), page)).toBe(false);
    expect(allowCapturePermission(display({ url: popover }), page)).toBe(false);
    expect(allowCapturePermission(display({ url: 'https://example.com/' }), page)).toBe(false);
    expect(allowCapturePermission(display({ mainFrame: false }), page)).toBe(false);
  });

  test('a page is the capture page by its address only', () => {
    expect(isCapturePage(`${page}#a`, page)).toBe(true);
    expect(isCapturePage(`${page}x`, page)).toBe(false);
  });
});
