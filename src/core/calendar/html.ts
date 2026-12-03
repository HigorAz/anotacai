const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi,
    (whole, dec, hex, name) => {
      if (name) return NAMED[name.toLowerCase()] ?? whole;
      const code = dec ? Number(dec) : Number.parseInt(hex, 16);
      return code > 0x10ffff ? whole : String.fromCodePoint(code);
    },
  );
}

/** Finds a text at or after a position. Positions only grow, so all calls together read the text once. */
function forward(html: string, what: string): (from: number) => number {
  let found = -2; // not looked yet
  return (from) => {
    if (found !== -1 && found < from) found = html.indexOf(what, from);
    return found;
  };
}

/** Where the comment that opens at a position ends, or -1. A browser also takes `--!>` and `<!-->`. */
function commentEnds(html: string): (open: number) => number {
  const plain = forward(html, '-->');
  const bang = forward(html, '--!>');
  return (open) => {
    const a = plain(open + 2);
    const b = bang(open + 2);
    if (b >= 0 && (a < 0 || b < a)) return b + 4;
    return a < 0 ? -1 : a + 3;
  };
}

/** Whether the last thing before a quote, white space aside, is `=`. */
function opensValue(html: string, quote: number): boolean {
  return /=\s{0,20}$/.test(html.slice(Math.max(0, quote - 21), quote));
}

/**
 * Where the tag that opens at a position ends, or -1. A `>` inside a quoted attribute does not end it.
 * Only a quote right after `=` opens one; in `title=don't` it is part of the value.
 */
function tagEnds(html: string): (open: number) => number {
  const plainEnd = forward(html, '>');
  const end = forward(html, '>');
  const double = forward(html, '"');
  const single = forward(html, "'");
  let quotes = true; // off once they do not add up: the searches above cannot go back
  return (open) => {
    const first = html[open + 1] ?? '';
    const plain = /[a-z/!?]/i.test(first) ? plainEnd(open) : -1;
    if (plain < 0 || !quotes || /[!?]/.test(first)) return plain + (plain < 0 ? 0 : 1);
    for (let at = open; at >= 0; ) {
      const close = end(at);
      const [d, s] = [double(at), single(at)];
      const quote = d < 0 || (s >= 0 && s < d) ? s : d;
      if (close < 0) break;
      if (quote < 0 || close < quote) return close + 1;
      if (!opensValue(html, quote)) {
        at = quote + 1;
        continue;
      }
      const pair = quote === d ? double(quote + 1) : single(quote + 1);
      at = pair < 0 ? -1 : pair + 1;
    }
    quotes = false;
    return plain + 1;
  };
}

/** The text without HTML comments. Only a comment that ends counts, and not inside a tag. */
export function withoutComments(html: string): string {
  const commentEnd = commentEnds(html);
  const tagEnd = tagEnds(html);
  const out: string[] = [];
  let kept = 0;
  let at = html.indexOf('<');
  while (at >= 0) {
    const end = html.startsWith('<!--', at) ? commentEnd(at) : -1;
    if (end >= 0) {
      out.push(html.slice(kept, at));
      kept = end;
    }
    at = html.indexOf('<', end >= 0 ? end : Math.max(at + 1, tagEnd(at)));
  }
  out.push(html.slice(kept));
  return out.join(' ');
}

// Elements whose content is not part of the message.
const HIDDEN = ['style', 'script', 'title'];
const BLOCK = /^\/?(?:p|div|br|tr|li|ul|ol|table|h[1-6]|blockquote|hr)\b/i;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

/**
 * Plain text of an HTML body. Link targets are kept as `label <address>`. The input comes from
 * strangers, so this is a single forward scan: no pattern that can go quadratic on a hostile body.
 */
export function htmlToText(html: string): string {
  // Only ASCII: lower case of some letters is longer and would shift every position after it.
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  const out: string[] = [];
  let href: string | undefined;
  let label = '';
  let at = 0;
  const commentEnd = commentEnds(html);
  const tagEnd = tagEnds(html);
  const text = (raw: string) => {
    const t = decodeEntities(raw.replace(/\s+/g, ' '));
    out.push(t);
    if (href !== undefined) label += t;
  };
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) break;
    if (open > at) text(html.slice(at, open));
    if (html.startsWith('<!--', open)) {
      const end = commentEnd(open);
      if (end < 0) text('<');
      at = end < 0 ? open + 1 : end;
      continue;
    }
    const end = tagEnd(open);
    if (end < 0) {
      text('<');
      at = open + 1;
      continue;
    }
    const tag = html.slice(open + 1, end - 1);
    at = end;
    const name = /^\/?[a-z0-9]*/i.exec(tag)?.[0].toLowerCase() ?? '';
    if (HIDDEN.includes(name)) {
      const hiddenEnd = lower.indexOf(`</${name}`, at);
      at = hiddenEnd < 0 ? html.length : hiddenEnd;
    } else if (name === 'a') {
      const m = HREF.exec(tag);
      href = m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : undefined;
      label = '';
    } else if (name === '/a') {
      if (href && label.trim() !== href) out.push(` <${href}>`);
      href = undefined;
    } else if (BLOCK.test(tag)) out.push('\n');
  }
  if (at < html.length) text(html.slice(at));
  return out
    .join('')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');
}
