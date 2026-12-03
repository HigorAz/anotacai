import { expect, test } from 'vitest';
import {
  decodeRegExport,
  isMicRegistry,
  MIC_REGISTRY_KEY,
  micExportArgs,
  parseMicRegistry,
} from '../../../src/core/recording/micRegistry.ts';

// `reg export <key> <file> /y` writes a .reg file in UTF-16 LE with a byte order mark, whatever the code page of
// the console, so paths with any letters come back as they are. A QWORD is hex(b): its 8 bytes, lowest first.
// Built from the documented layout with made-up apps, never from a real machine.
const ROOT = MIC_REGISTRY_KEY;
const qword = (n: bigint) =>
  `hex(b):${Array.from({ length: 8 }, (_, i) => ((n >> BigInt(8 * i)) & 0xffn).toString(16).padStart(2, '0')).join(',')}`;
const START = qword(0x1db3f2a5c6d7e80n);
const STOP = qword(0x1db3f2b0a1b2c30n);
const ZERO = qword(0n);

const app = (path: string, stop: string, start = START) =>
  [`[${ROOT}${path}]`, '"Value"="Allow"', `"LastUsedTimeStart"=${start}`, `"LastUsedTimeStop"=${stop}`].join(
    '\r\n',
  );
const file = (...keys: string[]) =>
  ['Windows Registry Editor Version 5.00', `[${ROOT}]\r\n"Value"="Allow"`, ...keys, ''].join('\r\n\r\n');
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

const NP = '\\NonPackaged';
const CALLS = 'C:\\Program Files\\Example Calls\\calls.exe';
const OWN = 'C:\\Users\\João Ninguém\\AppData\\Local\\Programs\\Anotacai\\Anotacai.exe';
const enc = (path: string) => path.replaceAll('\\', '#');

test('in-use app detected from captured registry output, as reg export writes it', () => {
  const text = decodeRegExport(
    utf16(file(app('\\ExampleCo.Recorder_8abc', STOP), app(`${NP}\\${enc(CALLS)}`, ZERO))),
  );
  expect(isMicRegistry(text)).toBe(true);
  expect(parseMicRegistry(text)).toEqual({ inUseBy: [CALLS] });
});

test('no app in use', () => {
  const text = decodeRegExport(utf16(file(app(`${NP}\\${enc(CALLS)}`, STOP))));
  expect(parseMicRegistry(text)).toEqual({ inUseBy: [] });
});

test('a user folder with letters outside ASCII reads back exactly, and Anotaçaí in it is left out', () => {
  const other = 'C:\\Users\\João Ninguém\\Apps\\Chamadas ñ 会議.exe';
  const text = decodeRegExport(
    utf16(file(app(`${NP}\\${enc(OWN)}`, ZERO), app(`${NP}\\${enc(other)}`, ZERO))),
  );
  expect(parseMicRegistry(text, OWN)).toEqual({ inUseBy: [other] });
});

test('a packaged app in use is named by its package', () => {
  const text = decodeRegExport(utf16(file(app('\\ExampleCo.Recorder_8abc', ZERO))));
  expect(parseMicRegistry(text).inUseBy).toEqual(['ExampleCo.Recorder_8abc']);
});

test('a start of 0, a QWORD of the wrong length or another type is not in use', () => {
  const short = 'hex(b):00,00,00,00';
  const dword = 'dword:00000000';
  const text = decodeRegExport(
    utf16(
      file(
        app(`${NP}\\a.exe`, ZERO, ZERO),
        app(`${NP}\\b.exe`, short),
        app(`${NP}\\c.exe`, dword),
        app(`${NP}\\d.exe`, `${ZERO},00`),
      ),
    ),
  );
  expect(parseMicRegistry(text).inUseBy).toEqual([]);
});

test('a file without the byte order mark is read as UTF-8, and garbage gives nothing', () => {
  expect(parseMicRegistry(decodeRegExport(Buffer.from(file(app(`${NP}\\x.exe`, ZERO))))).inUseBy).toEqual([
    'x.exe',
  ]);
  expect(parseMicRegistry(decodeRegExport(Buffer.from([0xff, 0xfe, 0x00]))).inUseBy).toEqual([]);
  expect(isMicRegistry(decodeRegExport(Buffer.alloc(0)))).toBe(false);
});

test('the export goes to the file it is given, replacing an old one', () => {
  expect(micExportArgs('C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\mic.reg')).toEqual([
    'export',
    ROOT,
    'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\mic.reg',
    '/y',
  ]);
});
