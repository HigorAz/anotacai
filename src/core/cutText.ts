const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** How far back, in code points, the edge of a character may be for a cut. */
const NEAR_EDGE = 20;

/** Code points from a position to the end. */
export const distance = (text: string, from: number): number => Array.from(text.slice(from)).length;

/** Where the character that holds `at` starts, or `at` itself when that is too far back. */
export function edgeBefore(text: string, at: number): number {
  const near = text.slice(0, at + 100); // what comes later can be long, and does not matter
  const edge = characters.segment(near).containing(at)?.index ?? at;
  return edge > 0 && distance(text.slice(0, at), edge) <= NEAR_EDGE ? edge : at;
}

/** At most `max` code points, cut where a character as a reader sees it starts if one is near. */
export function cutAtEdge(text: string, max: number): string {
  let count = 0;
  let end = 0;
  for (const point of text) {
    if (++count > max) return text.slice(0, edgeBefore(text, end));
    end += point.length;
  }
  return text;
}
