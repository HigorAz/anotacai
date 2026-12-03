/** The path as the file system sees it: decoded once, with the Windows drive letter in lower case. */
function pathOf(url: URL): string | undefined {
  // An encoded separator is one for the file system but not for the URL parser, so `..%2f` would climb out.
  if (/%(?:2f|5c)/i.test(url.pathname)) return undefined;
  return decodeURIComponent(url.pathname).replace(/^\/[A-Za-z]:/, (drive) => drive.toLowerCase());
}

/** True only for a page of the app itself: a file inside its renderer folder. */
export function isAppPage(url: string, rendererUrl: string): boolean {
  try {
    const page = new URL(url);
    const root = new URL(rendererUrl.endsWith('/') ? rendererUrl : `${rendererUrl}/`);
    const path = pathOf(page);
    const inside = pathOf(root);
    return (
      page.protocol === 'file:' &&
      page.host === root.host &&
      path !== undefined &&
      inside !== undefined &&
      path.startsWith(inside)
    );
  } catch {
    return false;
  }
}
