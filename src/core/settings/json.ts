/** Whether any object in this text, which must be valid JSON, has the same key twice. */
export function hasDuplicateKeys(text: string): boolean {
  // Of valid JSON, only strings, braces and the colon after a key matter here.
  const tokens = /("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/g;
  const open: Set<unknown>[] = [];
  for (const [token, string, colon] of text.matchAll(tokens)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') open.pop();
    else if (string !== undefined && colon !== undefined) {
      const keys = open.at(-1);
      const key: unknown = JSON.parse(string);
      if (keys?.has(key)) return true;
      keys?.add(key);
    }
  }
  return false;
}

/** The digits and the exponent of a number as JSON writes it, in one form. Its sign always survives. */
function decimal(token: string): string {
  const [, whole = '', fraction = '', exponent = '0'] =
    /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token) ?? [];
  const digits = (whole + fraction).replace(/^0+/, '');
  const short = digits.replace(/0+$/, '');
  if (short === '') return '0';
  return `${short}e${Number(exponent) - fraction.length + digits.length - short.length}`;
}

/** Whether reading and writing this text, which must be valid JSON, would change a number in it. */
export function losesNumber(text: string): boolean {
  const tokens = text.matchAll(/"(?:[^"\\]|\\.)*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g);
  for (const [, number] of tokens)
    if (number !== undefined && decimal(number) !== decimal(JSON.stringify(Number(number)))) return true;
  return false;
}
