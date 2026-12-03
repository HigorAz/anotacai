// The owner's own mail domains (the setting ownDomains): who on an invite is inside, and so whether a meeting is
// internal or has someone from outside (rules/reach.ts). A domain is written plainly, in lower case, as the part
// after the @ of an address: `example.com`. A domain under one of them (`mail.example.com`) is inside too, as a
// rule by domain has it. No wildcard, no @, no address, no spaces: what is kept is what is compared.
//
// Pure: the settings page parses what is typed with it, and the settings file is checked with it.

/** At most this many: a list longer than that is not one domain per company the owner works for. */
export const MAX_OWN_DOMAINS = 20;
const MAX_DOMAIN = 253;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

// Domains that many people who have nothing to do with each other share: set as an own domain, everyone under
// it would be inside, and a meeting with another company would read as internal. The suffixes are those under
// which anyone registers a domain, as `com.br`; the providers are the large public mail services. Neither list is
// complete, and need not be: the value is typed by the owner, and this catches the slip of typing the end of an
// address instead of the company's domain. A domain under one of them (`example.com.br`) is fine.
// biome-ignore format: a list of words, kept a few to a line
const PUBLIC_SUFFIXES = new Set([
  'com.br', 'org.br', 'net.br', 'gov.br', 'edu.br', 'art.br', 'blog.br', 'eco.br', 'ind.br', 'inf.br', 'jus.br',
  'leg.br', 'mil.br', 'nom.br', 'srv.br', 'tv.br', 'app.br', 'dev.br', 'log.br',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'ltd.uk', 'plc.uk', 'sch.uk', 'nhs.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'org.nz', 'net.nz', 'govt.nz', 'ac.nz',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'com.ar', 'org.ar', 'gob.ar', 'net.ar',
  'com.pt', 'org.pt', 'gov.pt', 'edu.pt',
  'co.in', 'net.in', 'org.in', 'gov.in', 'ac.in',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'com.co', 'com.pe', 'com.uy', 'com.py', 'com.bo', 'com.ve', 'com.ec',
  'co.za', 'org.za', 'com.es', 'org.es', 'com.tr', 'co.kr', 'or.kr', 'com.sg', 'com.hk', 'com.tw',
  'co.il', 'com.ua', 'com.pl', 'co.id', 'com.my', 'com.ph', 'com.vn', 'com.ng', 'com.eg', 'co.ke',
  'com.fr', 'co.at', 'or.at', 'co.th', 'in.th', 'com.sa', 'co.it', 'com.gr', 'com.ru', 'com.pk', 'com.bd',
  'com.qa', 'com.kw', 'co.ae', 'com.do', 'com.gt', 'com.pa', 'com.sv', 'com.ni', 'com.cu', 'co.cr', 'co.ve',
  'com.ve', 'co.ma', 'com.lb', 'com.jo', 'co.tz', 'co.ug', 'co.zw', 'com.gh', 'com.et', 'com.np', 'com.kh',
]);
// biome-ignore format: a list of words, kept a few to a line
const MAIL_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com',
  'yahoo.com.br', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me',
  'gmx.com', 'gmx.net', 'zoho.com', 'yandex.com', 'mail.com', 'uol.com.br', 'bol.com.br', 'terra.com.br',
  'ig.com.br', 'outlook.com.br', 'hotmail.com.br', 'live.com.br',
  'qq.com', '163.com', '126.com', 'sina.com', 'web.de', 'gmx.de', 'gmx.at', 'gmx.ch', 't-online.de',
  'freenet.de', 'mail.ru', 'bk.ru', 'inbox.ru', 'list.ru', 'yandex.ru', 'ya.ru', 'naver.com', 'daum.net',
  'fastmail.com', 'fastmail.fm', 'hey.com', 'tutanota.com', 'tuta.io', 'orange.fr', 'free.fr', 'laposte.net',
  'sfr.fr', 'wanadoo.fr', 'libero.it', 'virgilio.it', 'seznam.cz', 'wp.pl', 'o2.pl', 'interia.pl', 'rediffmail.com',
  'globo.com', 'r7.com', 'zipmail.com.br', 'sapo.pt', 'btinternet.com', 'comcast.net', 'verizon.net', 'att.net',
  'sbcglobal.net', 'ymail.com', 'rocketmail.com', 'aim.com', 'zohomail.com', 'gmx.us', 'email.com', 'inbox.com',
]);
// Services that run the same mail under the end of many countries' domains (yahoo.co.uk, outlook.pt, hotmail.fr):
// refused by name, before one country's ending or under any of the suffixes above, so the next one is caught too.
const PROVIDER_NAMES = new Set([
  'yahoo',
  'outlook',
  'hotmail',
  'live',
  'msn',
  'gmail',
  'aol',
  'icloud',
  'gmx',
  'yandex',
  'zoho',
]);

/** Why a domain cannot be an own domain though it is written as one: it is shared by people of many companies. */
export function sharedDomain(domain: string): 'suffix' | 'provider' | undefined {
  if (PUBLIC_SUFFIXES.has(domain)) return 'suffix';
  if (MAIL_PROVIDERS.has(domain)) return 'provider';
  const [name, ...rest] = domain.split('.');
  const ending = rest.join('.');
  const country = rest.length === 1 && /^[a-z]{2,3}$/.test(ending);
  return name !== undefined && PROVIDER_NAMES.has(name) && (country || PUBLIC_SUFFIXES.has(ending))
    ? 'provider'
    : undefined;
}

/**
 * Whether a text is one domain as the setting keeps it: lower case ASCII, at least two labels, and not one that
 * people of many companies share (sharedDomain).
 */
export function isOwnDomain(text: string): boolean {
  if (text.length > MAX_DOMAIN) return false;
  const labels = text.split('.');
  return (
    labels.length >= 2 &&
    labels.every((l) => LABEL.test(l)) &&
    !/^\d+$/.test(labels.at(-1) ?? '') &&
    sharedDomain(text) === undefined
  );
}

/**
 * The domains typed on the settings page, one after the other with commas, spaces or new lines between them.
 * An @ in front and a dot at the end are taken away, and upper case is lowered; anything else that is not a
 * domain is refused with the first one that is not, and nothing is kept. Each is kept once, in the order typed.
 */
export function readOwnDomains(typed: string): { domains: string[] } | { problem: string } {
  const words = typed
    .split(/[\s,;]+/)
    .map((w) => w.trim())
    .filter((w) => w !== '');
  const domains: string[] = [];
  for (const word of words) {
    const domain = word.toLowerCase().replace(/^@/, '').replace(/\.$/, '');
    const shared = sharedDomain(domain);
    if (shared === 'suffix')
      return {
        problem: `"${domain}" is the end of many companies' domains, not one of them: write yours, such as example.${domain}.`,
      };
    if (shared === 'provider')
      return {
        problem: `"${domain}" is a public mail service that people of any company use: write your company's domain.`,
      };
    if (!isOwnDomain(domain))
      return { problem: `"${word.slice(0, 60)}" is not a mail domain such as example.com.` };
    if (!domains.includes(domain)) domains.push(domain);
  }
  if (domains.length > MAX_OWN_DOMAINS) return { problem: `At most ${MAX_OWN_DOMAINS} domains.` };
  return { domains };
}
