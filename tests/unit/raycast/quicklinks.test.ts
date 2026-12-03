import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseAnotacaiUrl } from '../../../src/core/urlScheme.ts';

const ACTIONS = ['join-next', 'record-start', 'record-stop', 'record-pause', 'open-today'];

test('one quicklink file per action, each a link the app accepts, and a README', () => {
  const files = readdirSync('raycast').sort();
  expect(files).toEqual([...ACTIONS.map((a) => `${a}.json`), 'README.md'].sort());
  for (const action of ACTIONS) {
    const links = JSON.parse(readFileSync(`raycast/${action}.json`, 'utf8'));
    expect(links).toEqual([{ name: expect.stringMatching(/^Anotaçaí: /), link: `anotacai://${action}` }]);
    expect(parseAnotacaiUrl(links[0].link)).toEqual({ action });
  }
});

test('the README says record-start asks for a click', () => {
  expect(readFileSync('raycast/README.md', 'utf8')).toContain('never starts a recording by itself');
});
