import { describe, expect, test } from 'vitest';
import {
  type InputDevice,
  MICROPHONE_NAME_MAX,
  MICROPHONE_NOTICE,
  MICROPHONE_NOTICE_GAP_MS,
  microphoneNames,
  microphoneNotice,
  openMicrophone,
  pickMicrophone,
  systemChanged,
} from '../../../src/core/recording/microphone.ts';

// What Chromium lists on a Mac with a headset plugged in: the system's choice first, as an entry of its own that
// shares the group of the real device, then each device, then what is not a microphone.
const BUILT_IN = 'MacBook Pro Microphone (Built-in)';
const HEADSET = 'Jabra Evolve2 65 (0b0e:24c8)';
const input = (deviceId: string, label: string, groupId: string): InputDevice => ({
  kind: 'audioinput',
  deviceId,
  label,
  groupId,
});
const LISTED: InputDevice[] = [
  input('default', `Default - ${BUILT_IN}`, 'g-built'),
  input('a1', BUILT_IN, 'g-built'),
  input('b2', HEADSET, 'g-head'),
  { kind: 'audiooutput', deviceId: 'o1', label: 'MacBook Pro Speakers (Built-in)', groupId: 'g-built' },
  { kind: 'videoinput', deviceId: 'v1', label: 'FaceTime HD Camera', groupId: 'g-cam' },
];
// Before the page may read names: the same entries with nothing written on them.
const BLANK: InputDevice[] = LISTED.map((d) => ({
  ...d,
  label: '',
  deviceId: d.kind === 'audioinput' ? '' : d.deviceId,
}));

describe('the names a person picks from', () => {
  test('each microphone once, by its own name, without the entries that stand for the system choice', () => {
    expect(microphoneNames(LISTED)).toEqual([BUILT_IN, HEADSET]);
    const windows = [
      input('default', 'Default - Headset (Jabra)', 'g'),
      input('communications', 'Communications - Headset (Jabra)', 'g'),
      input('x', 'Headset (Jabra)', 'g'),
    ];
    expect(microphoneNames(windows)).toEqual(['Headset (Jabra)']);
  });

  test('nothing when names cannot be read, and never a name longer than a setting takes', () => {
    expect(microphoneNames(BLANK)).toEqual([]);
    const long = 'M'.repeat(MICROPHONE_NAME_MAX + 1);
    expect(microphoneNames([input('a', long, 'g'), input('b', HEADSET, 'h')])).toEqual([HEADSET]);
    expect(microphoneNames([input('a', HEADSET, 'g'), input('b', HEADSET, 'h')])).toEqual([HEADSET]);
  });
});

describe('the device of a name', () => {
  test('the one with exactly that name, never the system entry and never another kind', () => {
    expect(pickMicrophone(LISTED, HEADSET)).toEqual(LISTED[2]);
    expect(pickMicrophone(LISTED, BUILT_IN)).toEqual(LISTED[1]);
    expect(pickMicrophone(LISTED, 'MacBook Pro Speakers (Built-in)')).toBeUndefined();
    expect(pickMicrophone(LISTED, `Default - ${BUILT_IN}`)).toBeUndefined();
    expect(pickMicrophone(LISTED, 'Jabra')).toBeUndefined();
    expect(pickMicrophone(LISTED, '')).toBeUndefined();
    expect(pickMicrophone(BLANK, '')).toBeUndefined();
  });
});

type Stream = { device: string | undefined; group: string; closed: boolean };

/** A page whose devices are `listed`; names show from the start, or only once a stream is open. */
function page(
  listed: InputDevice[],
  opts: { namesNeedStream?: boolean; refuse?: string[]; devicesFail?: number[] } = {},
) {
  const opened: Stream[] = [];
  const calls: string[] = [];
  let looks = 0;
  const live = () => opened.some((s) => !s.closed);
  return {
    opened,
    calls,
    io: {
      async devices() {
        calls.push('devices');
        if (opts.devicesFail?.includes(++looks)) throw new DOMException('no', 'InvalidStateError');
        return opts.namesNeedStream && !live() ? BLANK : listed;
      },
      async open(deviceId?: string) {
        calls.push(deviceId === undefined ? 'open system' : `open ${deviceId}`);
        if (deviceId !== undefined && opts.refuse?.includes(deviceId))
          throw new DOMException('gone', 'OverconstrainedError');
        const real = listed.find((d) => d.deviceId === (deviceId ?? 'default'));
        const s: Stream = { device: deviceId, group: real?.groupId ?? '', closed: false };
        opened.push(s);
        return s;
      },
      close(s: Stream) {
        calls.push('close');
        s.closed = true;
      },
      groupOf: (s: Stream) => s.group,
    },
  };
}

describe('opening the microphone', () => {
  test('no name: the system microphone, with no look at the devices', async () => {
    const p = page(LISTED);
    const got = await openMicrophone('', p.io);
    expect(got).toEqual({ stream: p.opened[0], chosen: undefined });
    expect(p.calls).toEqual(['open system']);
  });

  test('a name that is connected: that device, opened once', async () => {
    const p = page(LISTED);
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(true);
    expect(got.stream.device).toBe('b2');
    expect(p.calls).toEqual(['devices', 'open b2']);
  });

  test('a name that is not connected: the system microphone, and it says so', async () => {
    const p = page(LISTED.filter((d) => d.label !== HEADSET));
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(false);
    expect(got.stream.device).toBeUndefined();
    expect(p.calls).toEqual(['devices', 'open system']);
  });

  test('a device that goes between the look and the open: the system microphone', async () => {
    const p = page(LISTED, { refuse: ['b2'] });
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(false);
    expect(got.stream.device).toBeUndefined();
    expect(p.calls).toEqual(['devices', 'open b2', 'open system']);
  });

  test('names that show only with a stream open: the system one first, then the chosen one in its place', async () => {
    const p = page(LISTED, { namesNeedStream: true });
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(true);
    expect(got.stream.device).toBe('b2');
    expect(p.calls).toEqual(['devices', 'open system', 'devices', 'close', 'open b2']);
    expect(p.opened.map((s) => s.closed)).toEqual([true, false]);
  });

  test('names that show only with a stream open, and the system microphone is the chosen one: it stays', async () => {
    const p = page(LISTED, { namesNeedStream: true });
    const got = await openMicrophone(BUILT_IN, p.io);
    expect(got.chosen).toBe(true);
    expect(got.stream).toBe(p.opened[0]);
    expect(p.calls).toEqual(['devices', 'open system', 'devices']);
    expect(p.opened[0]?.closed).toBe(false);
  });

  test('names that show only with a stream open, and the chosen one is not there: the system one stays', async () => {
    const p = page(
      LISTED.filter((d) => d.label !== HEADSET),
      { namesNeedStream: true },
    );
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(false);
    expect(got.stream).toBe(p.opened[0]);
    expect(p.opened).toHaveLength(1);
  });

  test('the chosen one refuses after the system one was closed for it: the system one is opened again', async () => {
    const p = page(LISTED, { namesNeedStream: true, refuse: ['b2'] });
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(false);
    expect(got.stream.device).toBeUndefined();
    expect(got.stream.closed).toBe(false);
    expect(p.calls).toEqual(['devices', 'open system', 'devices', 'close', 'open b2', 'open system']);
  });

  test('the devices cannot be listed at all: the system microphone, as if nothing were chosen', async () => {
    const p = page(LISTED, { devicesFail: [1, 2] });
    const got = await openMicrophone(HEADSET, p.io);
    expect(got.chosen).toBe(false);
    expect(got.stream.device).toBeUndefined();
    expect(p.opened).toHaveLength(1);
    expect(got.stream.closed).toBe(false);
  });

  test('the look fails after the system microphone was opened: that stream is the answer, never left open unseen', async () => {
    const p = page(LISTED, { namesNeedStream: true, devicesFail: [2] });
    const got = await openMicrophone(HEADSET, p.io);
    expect(got).toEqual({ stream: p.opened[0], chosen: false });
    expect(p.opened.filter((s) => !s.closed)).toEqual([got.stream]);
  });

  test('two microphones of one device, and the system has the other one: the chosen one is opened by itself', async () => {
    const LINE = 'Line In (Realtek Audio)';
    const MIC = 'Microphone (Realtek Audio)';
    const both = [
      input('default', `Default - ${MIC}`, 'g-card'),
      input('m', MIC, 'g-card'),
      input('l', LINE, 'g-card'),
    ];
    const p = page(both, { namesNeedStream: true });
    const got = await openMicrophone(LINE, p.io);
    expect(got.chosen).toBe(true);
    expect(got.stream.device).toBe('l');
    expect(p.opened.map((s) => s.closed)).toEqual([true, false]);
  });

  test('a system microphone that cannot be opened fails as it did before there was a choice', async () => {
    const p = page(LISTED.filter((d) => d.label !== HEADSET));
    p.io.open = async () => {
      throw new DOMException('no', 'NotAllowedError');
    };
    await expect(openMicrophone(HEADSET, p.io)).rejects.toMatchObject({ name: 'NotAllowedError' });
    await expect(openMicrophone('', p.io)).rejects.toMatchObject({ name: 'NotAllowedError' });
  });
});

describe('the system microphone became another one', () => {
  const now = [input('default', `Default - ${HEADSET}`, 'g-head'), ...LISTED.slice(1)];

  test('a stream of the system microphone gives way to the new one', () => {
    expect(systemChanged({ chosen: false, group: 'g-built' }, now)).toBe(true);
    expect(systemChanged({ chosen: false, group: 'g-head' }, now)).toBe(false);
  });

  test('the microphone the owner chose stays', () => {
    expect(systemChanged({ chosen: true, group: 'g-built' }, now)).toBe(false);
  });

  test('nothing is known of the stream, or no system entry is listed: it stays', () => {
    expect(systemChanged({ chosen: false, group: undefined }, now)).toBe(false);
    expect(systemChanged({ chosen: false, group: 'g-built' }, LISTED.slice(1))).toBe(false);
  });
});

describe('telling that the chosen microphone is not the one in use', () => {
  function notices(start = HEADSET) {
    const told: string[] = [];
    const state = { name: start, now: 1_000_000 };
    const opened = microphoneNotice(
      () => state.name,
      (n) => told.push(n),
      () => state.now,
    );
    return { told, state, opened };
  }

  test('once for a name, and again only after that microphone was in use in between', () => {
    const { told, state, opened } = notices();
    opened(false);
    opened(false);
    state.now += 10 * 60_000;
    opened(false);
    expect(told).toEqual([HEADSET]);
    opened(true);
    opened(false);
    expect(told).toEqual([HEADSET, HEADSET]);
  });

  test('another name chosen is told of at once', () => {
    const { told, state, opened } = notices();
    opened(false);
    state.name = BUILT_IN;
    opened(false);
    expect(told).toEqual([HEADSET, BUILT_IN]);
  });

  test('nothing when the chosen one opened, or when the choice was taken back meanwhile', () => {
    const { told, state, opened } = notices();
    opened(true);
    state.name = '';
    opened(false);
    expect(told).toEqual([]);
  });

  test('a window that says yes and no in turns gets one notification a minute for a name, no more', () => {
    const { told, state, opened } = notices();
    for (let i = 0; i < 50; i++) {
      opened(false);
      opened(true);
      state.now += 1000;
    }
    expect(told).toEqual([HEADSET]);
    state.now += MICROPHONE_NOTICE_GAP_MS;
    opened(false);
    expect(told).toEqual([HEADSET, HEADSET]);
  });

  test('a notification the minute held back is not lost: it comes at the next open after the minute', () => {
    const { told, state, opened } = notices();
    opened(false); // told
    state.now += 10_000;
    opened(true); // in use in between
    state.now += 20_000;
    opened(false); // missing again inside the minute: held back
    expect(told).toEqual([HEADSET]);
    state.now += 20_000;
    opened(false); // still inside the minute
    expect(told).toEqual([HEADSET]);
    state.now += 20_000;
    opened(false); // 70 s after the first one
    expect(told).toEqual([HEADSET, HEADSET]);
    opened(false);
    expect(told).toEqual([HEADSET, HEADSET]);
  });

  test('the words name the microphone and say which one is used', () => {
    expect(MICROPHONE_NOTICE(HEADSET)).toBe(`${HEADSET} is not connected. The system's microphone is used.`);
  });
});
