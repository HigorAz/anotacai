// An expression like /[. ]+$/ tries again at every character of every run, so a long run in the middle of a text
// takes minutes. These look at each character once.

/** `text` without the characters of `chars` at its end. `chars` are single code units. */
export function trimEndOf(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

/** `text` without the characters of `chars` at both ends. */
export function trimOf(text: string, chars: string): string {
  let start = 0;
  while (start < text.length && chars.includes(text.charAt(start))) start++;
  return trimEndOf(text.slice(start), chars);
}
