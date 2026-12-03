// Turns a captured calendar response into a fixture that is safe to commit.
// Default-deny: a value survives only if its place and its exact content are both known to be harmless.
import { readFileSync, writeFileSync } from 'node:fs';
import { isMain } from './is-main.ts';
import { scrubIcs } from './scrub/ics.ts';
import { scrubJson } from './scrub/json.ts';

export { scrubIcs, scrubJson };

// Scrubbed text in its one canonical form, which is what the guard compares fixtures with.
export function scrubText(name: string, text: string): string {
  if (name.toLowerCase().endsWith('.ics')) return scrubIcs(text);
  return `${JSON.stringify(scrubJson(JSON.parse(text)), null, 2)}\n`;
}

function main(): number {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('usage: node scripts/scrub-fixture.ts <captured.json|.ics> <fixture>');
    return 2;
  }
  const bytes = readFileSync(input);
  let scrubbed: string;
  try {
    scrubbed = scrubText(input, new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // The parser's own message quotes the file.
    console.error('scrub-fixture: the input is not UTF-8 text holding valid JSON or ICS');
    return 1;
  }
  writeFileSync(output, scrubbed);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
