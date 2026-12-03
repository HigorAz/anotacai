import { ModelError } from './errors.ts';

// Every release download answered 302 from github.com to the second host (read on 2026-11-24); GitHub's
// documentation names the same host for release assets.
const HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com']);

/** The only addresses a model may come from. Used for the pinned address and for every redirect. */
export function assertAllowedUrl(address: string, base?: string): URL {
  const url = URL.parse(address, base);
  if (!url) throw new ModelError('url-refused', 'The model server sent something that is not an address.');
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    throw new ModelError('url-refused', `Refused ${url.protocol}//${url.host}: only plain https is allowed.`);
  }
  if (!HOSTS.has(url.hostname)) {
    throw new ModelError('url-refused', `Refused ${url.hostname}: models only come from GitHub releases.`);
  }
  return url;
}
