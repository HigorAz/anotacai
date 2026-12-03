import { describe, expect, test } from 'vitest';
import {
  isMicRegistry,
  MIC_REGISTRY_KEY,
  micQueryArgs,
  parseMicRegistry,
  regPath,
} from '../../../src/core/recording/micRegistry.ts';

// Outputs of `reg query <key> /s` as Windows prints them: CRLF, a key line, then values indented by four spaces
// and parted by four. Built from the documented layout with made-up apps, never from a real machine.
const ROOT =
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';
const START = '0x1db3f2a5c6d7e80';
const STOP = '0x1db3f2b0a1b2c30';

function key(path: string, values: [string, string, string][]): string {
  return [`${ROOT}${path}`, ...values.map(([n, t, d]) => `    ${n}    ${t}    ${d}`)].join('\r\n');
}
const app = (path: string, stop: string, start = START) =>
  key(path, [
    ['Value', 'REG_SZ', 'Allow'],
    ['LastUsedTimeStart', 'REG_QWORD', start],
    ['LastUsedTimeStop', 'REG_QWORD', stop],
  ]);
const output = (...keys: string[]) =>
  `\r\n${[key('', [['Value', 'REG_SZ', 'Allow']]), ...keys].join('\r\n\r\n')}\r\n\r\n`;

const RECORDER = '\\ExampleCo.Recorder_8abc123xyz';
const NON_PACKAGED = '\\NonPackaged';
const CALLS = `${NON_PACKAGED}\\C:#Program Files#Example Calls#calls.exe`;
const OWN = `${NON_PACKAGED}\\C:#Users#ana#AppData#Local#Programs#Anotacai#Anotacai.exe`;
const OWN_EXE = 'C:\\Users\\ana\\AppData\\Local\\Programs\\Anotacai\\Anotacai.exe';

describe('parseMicRegistry', () => {
  test('in-use app detected from captured registry output', () => {
    const text = output(
      app(RECORDER, STOP),
      key(NON_PACKAGED, [['Value', 'REG_SZ', 'Allow']]),
      app(CALLS, '0x0'),
    );
    expect(parseMicRegistry(text)).toEqual({ inUseBy: ['C:\\Program Files\\Example Calls\\calls.exe'] });
  });

  test('no app in use', () => {
    const text = output(app(RECORDER, STOP), key(NON_PACKAGED, []), app(CALLS, STOP));
    expect(parseMicRegistry(text)).toEqual({ inUseBy: [] });
  });

  test('a packaged (MSIX) app in use is named by its package', () => {
    expect(parseMicRegistry(output(app(RECORDER, '0x0'), app(CALLS, STOP)))).toEqual({
      inUseBy: ['ExampleCo.Recorder_8abc123xyz'],
    });
  });

  test('packaged and non-packaged apps in use at once are both found, in the order given', () => {
    expect(parseMicRegistry(output(app(RECORDER, '0x0'), app(CALLS, '0x0'))).inUseBy).toEqual([
      'ExampleCo.Recorder_8abc123xyz',
      'C:\\Program Files\\Example Calls\\calls.exe',
    ]);
  });

  test("Anotaçaí's own executable is left out, whatever the case of its path", () => {
    const text = output(app(OWN, '0x0'), app(CALLS, '0x0'));
    expect(parseMicRegistry(text, OWN_EXE).inUseBy).toEqual(['C:\\Program Files\\Example Calls\\calls.exe']);
    expect(parseMicRegistry(text, OWN_EXE.toUpperCase()).inUseBy).toHaveLength(1);
    expect(parseMicRegistry(output(app(OWN, '0x0')), OWN_EXE)).toEqual({ inUseBy: [] });
    // Without its own path nothing is left out.
    expect(parseMicRegistry(text).inUseBy).toHaveLength(2);
  });

  test('an app that never used it, or has only one of the two times, is not in use', () => {
    const never = key(RECORDER, [['Value', 'REG_SZ', 'Allow']]);
    const stopOnly = key(CALLS, [['LastUsedTimeStop', 'REG_QWORD', '0x0']]);
    const startZero = app('\\Other.App_1', '0x0', '0x0');
    expect(parseMicRegistry(output(never, stopOnly, startZero))).toEqual({ inUseBy: [] });
  });

  test('a zero written another way still counts, and a large time is read exactly', () => {
    expect(parseMicRegistry(output(app(CALLS, '0x00000000'))).inUseBy).toHaveLength(1);
    expect(parseMicRegistry(output(app(CALLS, '0xffffffffffffffff'))).inUseBy).toEqual([]);
  });

  test('LF endings, as a test runner may give them, read the same', () => {
    const text = output(app(CALLS, '0x0')).replaceAll('\r\n', '\n');
    expect(parseMicRegistry(text).inUseBy).toHaveLength(1);
  });

  test('keys of other capabilities, deeper keys and values outside a key are not apps', () => {
    const webcam = ROOT.replace('\\microphone', '\\webcam');
    const text = [
      `    LastUsedTimeStop    REG_QWORD    0x0`,
      [
        `${webcam}\\ExampleCo.Camera_1`,
        '    LastUsedTimeStart    REG_QWORD    0x1',
        '    LastUsedTimeStop    REG_QWORD    0x0',
      ].join('\r\n'),
      app(`${RECORDER}\\Deeper`, '0x0'),
    ].join('\r\n\r\n');
    expect(parseMicRegistry(text)).toEqual({ inUseBy: [] });
  });

  test.each([
    ['nothing', ''],
    ['an error of reg', 'ERROR: The system was unable to find the specified registry key or value.\r\n'],
    ['noise', '\u0000\u0001 garbage ### REG_QWORD 0x0\r\n    LastUsedTimeStop\r\n'],
    ['a bad number', output(app(CALLS, '0xzz'))],
    [
      'a number of the wrong type',
      output(
        key(CALLS, [
          ['LastUsedTimeStart', 'REG_SZ', '0x1'],
          ['LastUsedTimeStop', 'REG_SZ', '0x0'],
        ]),
      ),
    ],
  ])('garbage output: %s gives no app', (_, text) => {
    expect(parseMicRegistry(text)).toEqual({ inUseBy: [] });
  });

  test('a huge output is read without trouble', () => {
    const many = Array.from({ length: 5000 }, (_, i) => app(`\\Example.App${i}_x`, STOP));
    const text = output(...many, app(CALLS, '0x0'));
    expect(parseMicRegistry(text).inUseBy).toEqual(['C:\\Program Files\\Example Calls\\calls.exe']);
  });
});

test('a value line is one only as reg writes it: indented, with nothing after its data', () => {
  const shifted = output(app(CALLS, '0x0')).replace('    LastUsedTimeStop', 'x    LastUsedTimeStop');
  expect(parseMicRegistry(shifted).inUseBy).toEqual([]);
  const tail = output(app(CALLS, '0x0')).replace('REG_QWORD    0x0', 'REG_QWORD    0x0 0x1');
  expect(parseMicRegistry(tail).inUseBy).toEqual([]);
});

test("Anotaçaí is left out by its key's own spelling, also when its folder has a # in it", () => {
  const own = 'C:\\Users\\ana\\Apps #2\\Anotacai.exe';
  const text = output(app(`${NON_PACKAGED}\\C:#Users#ana#Apps #2#Anotacai.exe`, '0x0'));
  expect(parseMicRegistry(text, own).inUseBy).toEqual([]);
  // Its short and long names both, as the app knows either.
  expect(parseMicRegistry(text, ['C:\\Users\\ana\\APPS~1\\Anotacai.exe', own]).inUseBy).toEqual([]);
  expect(parseMicRegistry(text, ['C:\\Users\\ana\\APPS~1\\Anotacai.exe']).inUseBy).toHaveLength(1);
});

describe('isMicRegistry', () => {
  test('the output of the key, and nothing else', () => {
    expect(isMicRegistry(output())).toBe(true);
    expect(isMicRegistry(output().replaceAll('\r\n', '\n'))).toBe(true);
    expect(isMicRegistry('')).toBe(false);
    expect(isMicRegistry('ERROR: The system was unable to find the specified registry key or value.')).toBe(
      false,
    );
    expect(isMicRegistry(`x${ROOT}`)).toBe(false);
  });
});

test('reg is asked for the key of this user and all below it', () => {
  expect(MIC_REGISTRY_KEY).toBe(ROOT);
  expect(micQueryArgs()).toEqual(['query', ROOT, '/s']);
});

test('reg.exe only from the Windows folder, when windir and SystemRoot agree on it', () => {
  expect(regPath({ SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' })).toBe(
    'C:\\Windows\\System32\\reg.exe',
  );
  expect(regPath({ SystemRoot: 'D:\\Win\\', windir: 'd:\\win' })).toBe('D:\\Win\\System32\\reg.exe');
  // Anything else: no reg.exe, so detection is off with its note.
  expect(regPath({})).toBeUndefined();
  expect(regPath({ SystemRoot: 'C:\\Windows' })).toBeUndefined();
  expect(regPath({ windir: 'C:\\Windows' })).toBeUndefined();
  expect(regPath({ SystemRoot: 'C:\\Windows', windir: 'C:\\Users\\ana\\fake' })).toBeUndefined();
  expect(regPath({ SystemRoot: 'Windows', windir: 'Windows' })).toBeUndefined();
  expect(regPath({ SystemRoot: '\\\\server\\share', windir: '\\\\server\\share' })).toBeUndefined();
  expect(regPath({ SystemRoot: 'C:\\Win\\..\\Users', windir: 'C:\\Win\\..\\Users' })).toBeUndefined();
  expect(regPath({ SystemRoot: 'C:\\', windir: 'C:\\' })).toBeUndefined();
});
