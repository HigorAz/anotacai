// Windows keeps 127 UTF-16 units of a tray tooltip (128 with its end) and cuts the rest wherever it falls, also
// inside a character. Anotaçaí cuts first, where a character a reader sees as one starts, and ends with an ellipsis.

export const TOOLTIP_MAX = 127;
const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function tooltipText(text: string): string {
  if (text.length <= TOOLTIP_MAX) return text;
  let end = 0;
  for (const { segment, index } of characters.segment(text)) {
    if (index + segment.length > TOOLTIP_MAX - 1) break;
    end = index + segment.length;
  }
  return `${text.slice(0, end)}…`;
}
