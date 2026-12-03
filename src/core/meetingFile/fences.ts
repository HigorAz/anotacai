import { trimEndOf } from '../trimChars.ts';

/** Follows Markdown line by line to tell which lines are inside a fenced code block. */
export type FenceReader = {
  /** True when the line is outside every fenced code block. Opening and closing lines are not outside. */
  outside: (line: string) => boolean;
  /** The block that is still open, if it hides what follows: what closes it and which line opened it, from 0. */
  openFence: () => { mark: string; line: number } | undefined;
};

const OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( {1,4}(?=\S)|(?= *$)| (?= ))/;

const indentOf = (line: string): number => /^ */.exec(line)?.[0].length ?? 0;

export function fenceReader(): FenceReader {
  let fence: { mark: string; list: number; line: number } | undefined;
  let count = -1;
  let list = 0; // where the text of the current list item starts, 0 outside lists

  return {
    outside(raw) {
      count++;
      const line = trimEndOf(raw, '\r\n').replace(/\t/g, '    ');
      const blank = line.trim() === '';
      if (fence) {
        // A block inside a list item ends with the item, closed or not.
        if (fence.list === 0 || blank || indentOf(line) >= fence.list) {
          const close = new RegExp(`^ {0,3}\\${fence.mark[0]}{${fence.mark.length},} *$`);
          if (close.test(line.slice(fence.list))) fence = undefined;
          return false;
        }
        fence = undefined;
      }
      if (blank) return true;

      let rest = line;
      if (list > 0 && indentOf(line) >= list) rest = line.slice(list);
      else list = 0;
      for (let item = LIST_ITEM.exec(rest); item; item = LIST_ITEM.exec(rest)) {
        list += item[0].length + (item[3] === '' ? 1 : 0);
        rest = rest.slice(item[0].length);
      }
      // A quote ends with the first line without >, so a block in it never reaches a marker.
      const open = OPEN.exec(rest);
      if (!open) return true;
      fence = { mark: open[1] ?? '', list, line: count };
      return false;
    },
    openFence: () => (fence && fence.list === 0 ? fence : undefined),
  };
}
