import { type Node, Parser } from 'commonmark';

/** What a Markdown reader makes of a text. */
export type Parsed = {
  headings: { level: number; text: string }[];
  links: { to: string; text: string }[];
  /** The text of every list item, links included. */
  items: string[];
  html: string[];
  /** How many there are of every other kind of node. */
  counts: Record<string, number>;
};

const parser = new Parser();

function textOf(node: Node): string {
  let out = '';
  const walker = node.walker();
  for (let e = walker.next(); e; e = walker.next()) {
    if (e.entering) out += e.node.type === 'softbreak' ? '\n' : (e.node.literal ?? '');
  }
  return out;
}

export function parsed(markdown: string): Parsed {
  const out: Parsed = { headings: [], links: [], items: [], html: [], counts: {} };
  const walker = parser.parse(markdown).walker();
  for (let e = walker.next(); e; e = walker.next()) {
    if (!e.entering) continue;
    const { node } = e;
    if (node.type === 'heading') out.headings.push({ level: node.level, text: textOf(node) });
    else if (node.type === 'link') out.links.push({ to: node.destination ?? '', text: textOf(node) });
    else if (node.type === 'item') out.items.push(textOf(node));
    else if (/^html/.test(node.type)) out.html.push((node.literal ?? '').trim());
    else out.counts[node.type] = (out.counts[node.type] ?? 0) + 1;
  }
  return out;
}

/** Kinds that no text from others may make. */
export const FOREIGN = [
  'image',
  'code',
  'code_block',
  'emph',
  'strong',
  'thematic_break',
  'linebreak',
] as const;

/** Links to web pages that show where they go. The other links are those of the template. */
export function splitLinks({ links }: Parsed): { web: Parsed['links']; own: Parsed['links'] } {
  const web = links.filter((l) => /^https?:\/\//.test(l.to));
  return { web, own: links.filter((l) => !web.includes(l)) };
}
