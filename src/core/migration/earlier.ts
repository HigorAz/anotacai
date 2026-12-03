// The marker lines the app wrote under its earlier name, exactly as its writer made them. Kept apart so that
// the digest can refuse a note that still has them without knowing anything else about the earlier name.

export const EARLIER_SECTION_LINE = /^<!-- \/?resenha:(?:summary|action-items|transcript) -->[ \t]*$/;
export const EARLIER_DIGEST_LINE = /^<!-- resenha:(?:start|end) -->[ \t]*$/;
export const EARLIER_NOTICE = 'Resenha rewrites this block, so anything you write in it is lost.';

/** The lines of a text as the earlier reader saw them: ended by LF or CRLF, a byte order mark set aside. */
export function earlierLines(text: string): string[] {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/);
}

/** Whether a daily note still has a digest marker of the earlier name: a new block must not be added beside it. */
export const hasEarlierDigestMarkers = (text: string): boolean =>
  earlierLines(text).some((line) => EARLIER_DIGEST_LINE.test(line));
