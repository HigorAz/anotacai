import { expect, test } from 'vitest';
import { renderTranscript, serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { findShortFront, readFront } from '../../../../src/core/meetingFile/frontmatter.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import {
  assignSpeakers,
  labelPhrases,
  nameOf,
  parseSpeakerFile,
  renameSpeaker,
  shownLabel,
  speakerLabels,
  VOICE_MIN_SEC,
} from '../../../../src/core/transcript/speakers.ts';
import type { MeetingFront, Phrase } from '../../../../src/shared/types.ts';

const me = (start: number, end: number, text = 'oi'): Phrase => ({ channel: 'me', start, end, text });
const others = (start: number, end: number, text = 'hello'): Phrase => ({
  channel: 'others',
  start,
  end,
  text,
});
const turn = (start: number, end: number, speaker: string) => ({ start, end, speaker });

test('Me phrases never get a diarized label', () => {
  const phrases = [me(0, 4), others(1, 3), me(5, 9)];
  const out = assignSpeakers(phrases, [turn(0, 10, 'S1')]);
  expect(out[0]).toEqual(me(0, 4));
  expect(out[0]).not.toHaveProperty('speaker');
  expect(out[2]).not.toHaveProperty('speaker');
  expect(out[1]?.speaker).toBe('S1');
});

test('phrase spanning two turns takes the larger overlap', () => {
  // 2 s with S1, 3 s with S2; then the other way round, so the order of the turns decides nothing.
  const turns = [turn(0, 5, 'S1'), turn(5, 12, 'S2')];
  expect(assignSpeakers([others(3, 8)], turns)[0]?.speaker).toBe('S2');
  expect(assignSpeakers([others(1, 6)], turns)[0]?.speaker).toBe('S1');
  expect(assignSpeakers([others(1, 6)], turns.toReversed())[0]?.speaker).toBe('S1');
});

test('a phrase that overlaps two turns as much takes the earlier one', () => {
  const turns = [turn(4, 6, 'S2'), turn(0, 2, 'S1')];
  expect(assignSpeakers([others(1, 5)], turns)[0]?.speaker).toBe('S1');
});

test('assignSpeakers changes nothing it is given and keeps the order', () => {
  const phrases = [others(10, 12), me(0, 1), others(0, 2)];
  const copy = structuredClone(phrases);
  const out = assignSpeakers(phrases, [turn(0, 3, 'S1'), turn(9, 13, 'S2')]);
  expect(phrases).toEqual(copy);
  expect(out.map((p) => p.speaker)).toEqual(['S2', undefined, 'S1']);
});

test('an Others phrase that no turn touches stays Others', () => {
  const out = assignSpeakers([others(20, 22)], [turn(0, 5, 'S1'), turn(22, 30, 'S2')]);
  expect(out[0]).not.toHaveProperty('speaker');
});

test('labelPhrases puts the owner names on the labels, and a voice without a name is Speaker and its number', () => {
  const out = labelPhrases([others(0, 2), others(5, 7), me(0, 1)], {
    turns: [turn(0, 3, 'S1'), turn(4, 8, 'S2')],
    names: { S1: 'Ana Souza', S2: '  ' },
  });
  expect(out.map((p) => p.speaker)).toEqual(['Ana Souza', 'Speaker 2', undefined]);
});

test.each([
  ['S1', 'Speaker 1'],
  ['S12', 'Speaker 12'],
  ['s1', 's1'],
  ['S', 'S'],
  ['S1a', 'S1a'],
  ['Ana Souza', 'Ana Souza'],
])('the label %j is shown as %j', (label, shown) => {
  expect(shownLabel(label)).toBe(shown);
});

// A phrase whose words have times is given to the voices word by word.

/** An Others phrase of one word a second from `start`. */
const said = (start: number, text: string): Phrase => {
  const words = text.split(' ').map((_, i) => i);
  return { channel: 'others', start, end: start + words.length, text, words };
};

test('a phrase two voices share has both, each from the start of its first word, and its main voice', () => {
  // S1 speaks to 13.4 s, S2 from there: the word that starts at 13 s is more S1's, the one at 14 s is S2's.
  const out = assignSpeakers([said(10, 'a b c d e f g h i j')], [turn(0, 13.6, 'S1'), turn(13.6, 30, 'S2')]);
  expect(out[0]?.voices).toEqual([
    { from: 0, speaker: 'S1' },
    { from: 4, speaker: 'S2' },
  ]);
  expect(out[0]?.speaker).toBe('S2');
});

test('a phrase of one voice has no voices list, only its speaker', () => {
  const out = assignSpeakers([said(10, 'a b c d')], [turn(0, 30, 'S1')]);
  expect(out[0]?.speaker).toBe('S1');
  expect(out[0]).not.toHaveProperty('voices');
});

test('a voice heard for less than 1.5 s between two parts of one other voice stays with that voice', () => {
  // S2 says one word (1 s) in the middle of what S1 says.
  const inside = assignSpeakers(
    [said(0, 'a b c d e f g h')],
    [turn(0, 4, 'S1'), turn(4, 5, 'S2'), turn(5, 8, 'S1')],
  );
  expect(inside[0]?.speaker).toBe('S1');
  expect(inside[0]).not.toHaveProperty('voices');
  expect(VOICE_MIN_SEC).toBe(1.5);
});

test('a short voice between two different voices keeps its part: it is a turn, not a word under someone', () => {
  const between = assignSpeakers(
    [said(0, 'a b c d e f g h')],
    [turn(0, 4, 'S1'), turn(4, 5, 'S2'), turn(5, 8, 'S3')],
  );
  expect(between[0]?.voices).toEqual([
    { from: 0, speaker: 'S1' },
    { from: 4, speaker: 'S2' },
    { from: 5, speaker: 'S3' },
  ]);
});

test('a voice that speaks for seconds is not lost because a blink of another voice cut it in two', () => {
  // S2 speaks from 3 s to 6 s, but for 0.2 s in the middle the split heard S1.
  const phrase: Phrase = {
    channel: 'others',
    start: 0,
    end: 10,
    text: 'a b c d e f g h i j',
    words: [0, 1, 2, 3, 3.7, 4.4, 4.6, 5.3, 6, 8],
  };
  const turns = [
    turn(0, 3, 'S1'),
    turn(3, 4.4, 'S2'),
    turn(4.4, 4.6, 'S1'),
    turn(4.6, 6, 'S2'),
    turn(6, 10, 'S1'),
  ];
  // The shortest goes first: the blink joins the two halves of S2, which are then 3 s together and stay.
  expect(assignSpeakers([phrase], turns)[0]?.voices).toEqual([
    { from: 0, speaker: 'S1' },
    { from: 3, speaker: 'S2' },
    { from: 6, speaker: 'S1' },
  ]);
});

test('a voice heard for 1.5 s or more inside a phrase has its own part', () => {
  const out = assignSpeakers(
    [said(0, 'a b c d e f g h')],
    [turn(0, 4, 'S1'), turn(4, 6, 'S2'), turn(6, 8, 'S1')],
  );
  expect(out[0]?.voices).toEqual([
    { from: 0, speaker: 'S1' },
    { from: 4, speaker: 'S2' },
    { from: 6, speaker: 'S1' },
  ]);
});

test('a short voice at the start or the end of a phrase keeps its part: it may go on in the next phrase', () => {
  const turns = [turn(0, 1, 'S2'), turn(1, 7, 'S1'), turn(7, 20, 'S2')];
  const out = assignSpeakers([said(0, 'a b c d e f g h'), said(8, 'i j k')], turns);
  expect(out[0]?.voices).toEqual([
    { from: 0, speaker: 'S2' },
    { from: 1, speaker: 'S1' },
    { from: 7, speaker: 'S2' },
  ]);
  expect(out[1]?.speaker).toBe('S2');
});

test('a word no turn covers takes the voice of the word before it, or of the next when it is the first', () => {
  const out = assignSpeakers(
    [said(0, 'a b c d e f g h')],
    // Nothing from 0 to 1 s and from 3 to 4 s.
    [turn(1, 3, 'S1'), turn(4, 8, 'S2')],
  );
  expect(out[0]?.voices).toEqual([
    { from: 0, speaker: 'S1' },
    { from: 4, speaker: 'S2' },
  ]);
});

test('a phrase without word times takes the voice it overlaps most, whole, however short it is', () => {
  const turns = [turn(0, 4, 'S1'), turn(4, 5, 'S2'), turn(5, 9, 'S1')];
  const out = assignSpeakers([others(0, 4), others(4.2, 4.9, 'yes'), others(5, 9)], turns);
  expect(out.map((p) => [p.speaker, p.voices])).toEqual([
    ['S1', undefined],
    ['S2', undefined],
    ['S1', undefined],
  ]);
});

test('labelPhrases names the voices of a shared phrase, and two labels with one name are one voice', () => {
  const turns = [turn(0, 3, 'S1'), turn(3, 6, 'S2'), turn(6, 9, 'S3')];
  const phrase = said(0, 'a b c d e f g h i');
  expect(labelPhrases([phrase], { turns, names: { S2: 'Ana Souza' } })[0]?.voices).toEqual([
    { from: 0, speaker: 'Speaker 1' },
    { from: 3, speaker: 'Ana Souza' },
    { from: 6, speaker: 'Speaker 3' },
  ]);
  const one = labelPhrases([phrase], { turns, names: { S1: 'Ana Souza', S2: 'Ana Souza' } })[0];
  expect(one?.voices).toEqual([
    { from: 0, speaker: 'Ana Souza' },
    { from: 6, speaker: 'Speaker 3' },
  ]);
  const all = labelPhrases([phrase], { turns, names: { S1: 'Ana', S2: 'Ana', S3: 'Ana' } })[0];
  expect(all?.speaker).toBe('Ana');
  expect(all).not.toHaveProperty('voices');
});

test('speakerLabels lists the labels in the order they first speak', () => {
  expect(speakerLabels([turn(9, 10, 'S2'), turn(0, 1, 'S1'), turn(3, 4, 'S2')])).toEqual(['S1', 'S2']);
});

test('parseSpeakerFile takes only what it can use', () => {
  const good = { turns: [turn(0, 1, 'S1')], names: { S1: 'Ana Souza' } };
  expect(parseSpeakerFile(JSON.stringify(good))).toEqual(good);
  expect(parseSpeakerFile('{')).toBeUndefined();
  expect(parseSpeakerFile(JSON.stringify({ turns: [{ start: 2, end: 1, speaker: 'S1' }], names: {} }))).toBe(
    undefined,
  );
  expect(parseSpeakerFile(JSON.stringify({ turns: [], names: { S1: 5 } }))).toBeUndefined();
});

// A meeting file as the app writes it, then changed by the owner in the places that are theirs.
const START = '2026-11-24T15:00:00-03:00';
const front: MeetingFront = {
  id: 'm1',
  title: 'Weekly',
  start: START,
  source: 'adhoc',
  attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
  languages: ['en'],
  speakers: ['Me', 'S1', 'S10'],
  summary: 'off',
};
const PHRASES: Phrase[] = [
  me(1, 2, 'bom dia'),
  { ...others(3, 4, 'S1: is not a label here'), speaker: 'S1' },
  { ...others(5, 6, 'and S1 again'), speaker: 'S10' },
  { ...others(7, 8, 'last'), speaker: 'S1' },
];
const transcript = renderTranscript(START, PHRASES);
/** The lines the real writer gives when the voice `from` has the name `to`: a rename keeps every time. */
const renamed = (from: string, to: string): string[] =>
  renderTranscript(
    START,
    PHRASES.map((p) => (p.speaker === from ? { ...p, speaker: to } : p)),
  ).split('\n');
const made = serializeMeeting(front, { Transcript: transcript, 'My notes': '[15:00:03] S1: my own line' });
const withOwner = made.replace('## My notes\n', '## Decisions\n[15:00:03] S1: decided here\n\n## My notes\n');

/** The file without its frontmatter and Transcript section: what is the owner's. */
function ownerPart(text: string): string {
  const { bodyStart } = findShortFront(text);
  const body = text.slice(bodyStart);
  return body.replace(/<!-- anotacai:transcript -->[\s\S]*<!-- \/anotacai:transcript -->/, '');
}

test('rename updates transcript and frontmatter only', () => {
  const out = renameSpeaker(withOwner, 'S1', 'Ana Souza');
  expect(ownerPart(out)).toBe(ownerPart(withOwner));
  expect(readOwnedSection(out, 'Transcript').split('\n')).toEqual(renamed('S1', 'Ana Souza'));
  const { yamlStart, yamlEnd } = findShortFront(out);
  expect(readFront(out.slice(yamlStart, yamlEnd)).speakers).toEqual(['Me', 'Ana Souza', 'S10']);
  // Every other key is as it was, byte for byte.
  const lines = (t: string) => t.slice(0, findShortFront(t).bodyStart).split('\n');
  const changed = lines(out).filter((l, i) => l !== lines(withOwner)[i]);
  expect(changed).toEqual(['speakers: [Me, Ana Souza, S10]']);
});

test('rename leaves the owner part byte-identical in a file with CRLF line ends', () => {
  const crlf = withOwner.replace(/\n/g, '\r\n');
  const out = renameSpeaker(crlf, 'S1', 'Ana Souza');
  expect(ownerPart(out)).toBe(ownerPart(crlf));
  expect(out).not.toMatch(/[^\r]\n/);
  expect(out).toContain(`${renamed('S1', 'Ana Souza')[3]}\r\n`);
});

test('renaming a speaker in a block list keeps that line comment', () => {
  const block = withOwner.replace(
    'speakers: [Me, S1, S10]\n',
    'speakers:\n  - Me\n  - S1 # the one from finance\n  - S10\n',
  );
  const out = renameSpeaker(block, 'S1', 'Ana Souza');
  expect(out).toContain('  - Ana Souza # the one from finance\n');
  expect(out).toContain('  - Me\n  - Ana Souza # the one from finance\n  - S10\n');
});

test('a name that needs quotes is quoted and reads back', () => {
  const out = renameSpeaker(withOwner, 'S1', 'Ana, of [sales]');
  const { yamlStart, yamlEnd } = findShortFront(out);
  expect(readFront(out.slice(yamlStart, yamlEnd)).speakers).toEqual(['Me', 'Ana, of [sales]', 'S10']);
  expect(out).toContain(renamed('S1', 'Ana, of [sales]')[3]);
});

test('a name another label already has is listed once', () => {
  const out = renameSpeaker(withOwner, 'S10', 'S1');
  const { yamlStart, yamlEnd } = findShortFront(out);
  expect(readFront(out.slice(yamlStart, yamlEnd)).speakers).toEqual(['Me', 'S1']);
  // A text rename: the two lines of S1 stay two lines, each with its time.
  expect(out).toContain((transcript.split('\n')[2] as string).replace('] S10: ', '] S1: '));
});

test('Me is never renamed, and no name can pass for Me', () => {
  expect(renameSpeaker(withOwner, 'Me', 'Ana Souza')).toBe(withOwner);
  const out = renameSpeaker(withOwner, 'S1', 'me');
  expect(out).toContain(renamed('S1', 'me')[3]);
  expect(renameSpeaker(withOwner, 'S1', ' : ')).toBe(withOwner);
});

test('a paragraph of several phrases is renamed as one line', () => {
  const heard = [
    { ...others(1, 2, 'first part'), speaker: 'S1' },
    { ...others(2.5, 3, 'second part'), speaker: 'S1' },
    me(3.2, 4, 'a reply'),
  ];
  const body = renderTranscript(START, heard);
  const file = serializeMeeting({ ...front, speakers: ['S1', 'Me'] }, { Transcript: body });
  const lines = readOwnedSection(renameSpeaker(file, 'S1', 'Ana Souza'), 'Transcript').split('\n');
  expect(lines.map((l) => l.replace(/^\[\S+\] /, ''))).toEqual([
    'Ana Souza: first part second part',
    'Me: a reply',
  ]);
  expect(lines).toEqual(
    renderTranscript(
      START,
      heard.map((p) => (p.speaker === 'S1' ? { ...p, speaker: 'Ana Souza' } : p)),
    ).split('\n'),
  );
});

test('a line past a day of recording is renamed too', () => {
  const body = renderTranscript(START, [{ ...others(25 * 3600 + 5, 25 * 3600 + 6, 'late'), speaker: 'S1' }]);
  const file = serializeMeeting({ ...front, speakers: ['S1'] }, { Transcript: body });
  expect(readOwnedSection(renameSpeaker(file, 'S1', 'Ana Souza'), 'Transcript')).toBe(
    '[25:00:05] Ana Souza: late',
  );
});

test('turns that overlap or come out of order give each word the turn it shares the most time with', () => {
  // S1 is one long turn; S2 speaks over it from 3 s to 6 s in a turn of its own that starts later and ends sooner.
  const turns = [turn(3, 6.2, 'S2'), turn(0, 9, 'S1'), turn(2.9, 3, 'S3')];
  const out = assignSpeakers([said(0, 'a b c d e f g h i')], turns);
  // A tie goes to the earlier turn: S1, which began first, keeps every word it fully shares.
  expect(out[0]?.speaker).toBe('S1');
  expect(out[0]).not.toHaveProperty('voices');
});

test('many turns and phrases are labelled in one pass each', () => {
  // 100,000 turns, the most a speaker file may hold. A look at every turn for every phrase would take minutes.
  const turns = Array.from({ length: 100_000 }, (_, i) => turn(i * 3, i * 3 + 3, i % 2 ? 'S2' : 'S1'));
  const phrases = Array.from({ length: 100_000 }, (_, i) => said(i * 3, 'a b c'));
  const began = performance.now();
  const out = assignSpeakers(phrases, turns);
  expect(performance.now() - began).toBeLessThan(3000);
  expect(out[1]?.speaker).toBe('S2');
  expect(out[99_998]?.speaker).toBe('S1');
});

test('one turn as long as the recording does not make every word look at every turn', () => {
  // The split heard one voice from start to end (a hum, say) and 100,000 short turns beside it.
  const turns = [
    turn(0, 86_400, 'S9'),
    ...Array.from({ length: 100_000 }, (_, i) => turn(i * 0.5, i * 0.5 + 0.5, i % 2 ? 'S2' : 'S1')),
  ];
  const words = Array.from({ length: 400 }, (_, i) => i * 0.05);
  const phrases = Array.from(
    { length: 300 },
    (_, i): Phrase => ({
      channel: 'others',
      // Late in the day, so that tens of thousands of turns begin before each of them.
      start: 40_000 + i * 25,
      end: 40_000 + i * 25 + 20,
      text: words.map(() => 'w').join(' '),
      words,
    }),
  );
  const began = performance.now();
  const out = assignSpeakers(phrases, turns);
  // 120,000 words: against every turn that is 12,000,000,000 looks, far past any limit here.
  expect(performance.now() - began).toBeLessThan(3000);
  expect(out[0]?.speaker).toBe('S9');
});

test('a phrase more turns reach than voices could be told apart in takes one voice whole', () => {
  // 80 turns of S1 in its first ten seconds and 80 of S2 in its last ten, an eighth of a second each (a length
  // that is exact, so all share the same time with the phrase and the first wins): word by word, two parts.
  const turns = Array.from({ length: 160 }, (_, i) => turn(i / 8, (i + 1) / 8, i < 80 ? 'S1' : 'S2'));
  const phrase = said(0, 'a b c d e f g h i j k l m n o p q r s t');
  const out = assignSpeakers([phrase], turns);
  expect(out[0]?.speaker).toBe('S1');
  expect(out[0]).not.toHaveProperty('voices');
  // With few enough turns the same phrase has both.
  const few = [turn(0, 10, 'S1'), turn(10, 20, 'S2')];
  expect(assignSpeakers([phrase], few)[0]?.voices).toHaveLength(2);
});

test('a label that is also a word of the language of the code is a label like any other', () => {
  const file = {
    turns: [turn(0, 3, 'constructor'), turn(3, 6, 'toString')],
    names: { toString: 'Ana Souza' },
  };
  expect(labelPhrases([others(0, 2), others(4, 5)], file).map((p) => p.speaker)).toEqual([
    'constructor',
    'Ana Souza',
  ]);
});

// A phrase too short for a voice of its own (no turn covers it) between two phrases of one voice is that voice's.
test('a short phrase no turn covers takes the voice of the phrases on both sides of it when they are one voice', () => {
  const turns = [turn(0, 3, 'S1'), turn(4, 9, 'S1'), turn(9, 12, 'S2')];
  const out = assignSpeakers(
    [others(0, 3), others(3.1, 3.3, 'yes'), others(3.4, 3.43, 'and'), others(4, 9), others(9, 12)],
    turns,
  );
  expect(out.map((p) => p.speaker)).toEqual(['S1', 'S1', 'S1', 'S1', 'S2']);
});

test.each<[string, Phrase[], (string | undefined)[]]>([
  [
    'between two different voices',
    [others(0, 3), others(3.1, 3.3, 'yes'), others(9, 12)],
    ['S1', undefined, 'S2'],
  ],
  ['with nothing after it yet', [others(0, 3), others(3.1, 3.3, 'yes')], ['S1', undefined]],
  ['with nothing before it', [others(3.1, 3.3, 'yes'), others(4, 9)], [undefined, 'S1']],
  [
    'more than two seconds after the phrase before it',
    [others(0, 0.8), others(3.1, 3.3, 'yes'), others(4, 9)],
    ['S1', undefined, 'S1'],
  ],
  [
    'more than two seconds before the phrase after it',
    [others(0, 3), others(3.1, 3.3, 'yes'), others(5.4, 9)],
    ['S1', undefined, 'S1'],
  ],
  [
    'as long as a turn of its own would be',
    [others(0, 1.5), others(1.6, 3.2, 'a whole answer'), others(4, 9)],
    ['S1', undefined, 'S1'],
  ],
])('a phrase no turn covers stays as it is %s', (_name, phrases, expected) => {
  // S1 speaks from 0 to 3 s (to 1.5 s and to 0.8 s where the first phrase is that short) and from 4 s; S2 from 9 s.
  const first = phrases[0]?.end ?? 3;
  const turns = [turn(0, Math.min(3, first), 'S1'), turn(4, 9, 'S1'), turn(9, 12, 'S2')];
  expect(assignSpeakers(phrases, turns).map((p) => p.speaker)).toEqual(expected);
});

test('the microphone between them changes nothing, and the voice at the edge of a shared phrase is the one that counts', () => {
  const shared: Phrase = { ...said(0, 'a b c d e f'), end: 6 };
  // S1 for three words, then S2: the short phrase after it is between S2 and S2.
  const turns = [turn(0, 3, 'S1'), turn(3, 6, 'S2'), turn(7, 10, 'S2')];
  const out = assignSpeakers([shared, me(6, 6.5), others(6.2, 6.4, 'ok'), others(7, 10)], turns);
  expect(out.map((p) => p.speaker)).toEqual(['S1', undefined, 'S2', 'S2']);
  expect(out[0]?.voices?.at(-1)?.speaker).toBe('S2');
});

test('a run of short phrases no turn covers is taken as one: all of it takes the voice, or none of it does', () => {
  // S1 to 10 s and from 13.8 s; three phrases of a second each in between, 0.2 s apart.
  const turns = [turn(0, 10, 'S1'), turn(13.8, 20, 'S1')];
  const run = [others(10.2, 11.2, 'a'), others(11.4, 12.4, 'b'), others(12.6, 13.6, 'c')];
  const out = assignSpeakers([others(0, 10), ...run, others(13.8, 20)], turns);
  expect(out.map((p) => p.speaker)).toEqual(['S1', 'S1', 'S1', 'S1', 'S1']);
  // The same run with S2 after it, and with a silence of three seconds inside it: nobody's.
  const other = assignSpeakers(
    [others(0, 10), ...run, others(13.8, 20)],
    [turn(0, 10, 'S1'), turn(13.8, 20, 'S2')],
  );
  expect(other.map((p) => p.speaker)).toEqual(['S1', undefined, undefined, undefined, 'S2']);
  const apart = [others(10.2, 11.2, 'a'), others(14.4, 15.4, 'b')];
  const far = assignSpeakers(
    [others(0, 10), ...apart, others(15.6, 20)],
    [turn(0, 10, 'S1'), turn(15.6, 20, 'S1')],
  );
  expect(far.map((p) => p.speaker)).toEqual(['S1', undefined, undefined, 'S1']);
});

test('a speaker file may say which labels were named by voice memory, and nothing else may be in it', () => {
  const file = { turns: [turn(0, 1, 'S1')], names: { S1: 'Ana Souza' }, byVoice: ['S1'] };
  expect(parseSpeakerFile(JSON.stringify(file))).toEqual(file);
  expect(parseSpeakerFile(JSON.stringify({ ...file, byVoice: [1] }))).toBeUndefined();
  expect(parseSpeakerFile(JSON.stringify({ ...file, byVoice: 'S1' }))).toBeUndefined();
  expect(parseSpeakerFile(JSON.stringify({ ...file, byWhom: ['S1'] }))).toBeUndefined();
});

test('the main voice of a shared phrase is the name that speaks longest, also when two labels have that name', () => {
  // S1 for three seconds, S2 for four, S3 for three: S1 and S3 are one person by the name the owner gave both.
  const turns = [turn(0, 3, 'S1'), turn(3, 7, 'S2'), turn(7, 10, 'S3')];
  const out = labelPhrases([said(0, 'a b c d e f g h i j')], {
    turns,
    names: { S1: 'Ana Souza', S3: 'Ana Souza' },
  });
  expect(out[0]?.speaker).toBe('Ana Souza');
  expect(out[0]?.voices?.map((v) => v.speaker)).toEqual(['Ana Souza', 'Speaker 2', 'Ana Souza']);
});

test('a name kept for a label that reads like one of the labels of the app is as no name', () => {
  // A build from before 2026-11-30 let "Speaker 1" be saved as a name: on S2 it would join that voice to S1.
  const file = { turns: [turn(0, 3, 'S1'), turn(4, 8, 'S2')], names: { S2: 'Speaker 1', S1: 'Others' } };
  expect(labelPhrases([others(0, 2), others(5, 7)], file).map((p) => p.speaker)).toEqual([
    'Speaker 1',
    'Speaker 2',
  ]);
  expect(nameOf(file, 'S2')).toBeUndefined();
  expect(nameOf({ ...file, names: { S2: 'Ana Souza' } }, 'S2')).toBe('Ana Souza');
});
