import { isZone } from './zones.ts';

const LINKS: [RegExp, string][] = [
  [
    /https?:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s"'<>\\]+/gi,
    'https://teams.microsoft.com/l/meetup-join/',
  ],
  [/https?:\/\/(?:[\w-]+\.)*zoom\.us\/(?:j|w|s|wc|my)\/[^\s"'<>\\]+/gi, 'https://zoom.us/j/'],
  [/https?:\/\/meet\.google\.com\/[^\s"'<>\\]+/gi, 'https://meet.google.com/'],
  [
    /https?:\/\/(?:[\w-]+\.)*webex\.com\/(?:(?:meet|join|j)\/|(?:[\w.-]+\/)?j\.php\?)[^\s"'<>\\]+/gi,
    'https://example.webex.com/meet/',
  ],
];

// Replaces values with numbered placeholders. Numbers follow first appearance and nothing is recognised as
// "already scrubbed", so scrubbing a scrubbed file gives the same file and a raw value cannot pose as ours.
export class Scrubber {
  private maps = new Map<string, Map<string, number>>();

  private n(kind: string, value: string): number {
    const map = this.maps.get(kind) ?? new Map<string, number>();
    this.maps.set(kind, map);
    const known = map.get(value);
    if (known !== undefined) return known;
    map.set(value, map.size + 1);
    return map.size;
  }

  id(v: string): string {
    return v === '' ? v : `id-${this.n('id', v)}`;
  }

  uid(v: string): string {
    return `uid-${this.n('uid', v)}@example.com`;
  }

  key(v: string): string {
    return `key-${this.n('key', v)}`;
  }

  zone(v: string): string {
    return v === '' || isZone(v) ? v : `Zone ${this.n('zone', v)}`;
  }

  person(address: string): { name: string; address: string } {
    const k = this.n('person', address.toLowerCase());
    return { name: `Person ${k}`, address: `person${k}@example.com` };
  }

  private links(v: string): string[] {
    return LINKS.flatMap(([re, base]) => [...v.matchAll(re)].map((m) => ({ at: m.index, raw: m[0], base })))
      .sort((x, y) => x.at - y.at)
      .map(({ raw, base }) => `${base}SCRUBBED${this.n('link', raw)}`);
  }

  text(v: string): string {
    if (v === '') return v;
    const links = this.links(v);
    if (links.length === 1 && /^https?:\/\/\S+$/i.test(v)) return links[0] ?? '';
    return [`Text ${this.n('text', v)}`, ...links].join(' ');
  }
}
