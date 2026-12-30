/**
 * A PATH OF THIS APP, written in somebody's words: `/d/<computer>/…`, nothing else. Words may name one page of Ferretry that way (a notice's
 * "Settings › Logins"), and a press may OPEN that page, never do anything there. It is the computer's id that is returned, so the caller can ask
 * whether this device knows that computer.
 *
 * Strict on purpose: `//host` and a backslash are another site, an encoded slash, backslash or dot hides what the path really is, a dot part
 * (`/d/x/../../pair`) leaves the computer it names, and an empty part is no page. A full address of this very site is an ordinary link.
 */
const COMPUTER = /^[A-Za-z0-9_-]+$/u;
const HIDING = /%(?:2e|2f|5c)/iu;

export const ownAppComputer = (href: string): string | undefined => {
  if (!href.startsWith('/d/') || href.startsWith('//') || href.includes('\\') || HIDING.test(href)) return undefined;
  const path = href.split(/[?#]/u, 1)[0] ?? '';
  const parts = path.split('/');
  const [, , computer = '', ...page] = parts;
  if (!COMPUTER.test(computer)) return undefined;
  if (page.some((part, at) => part === '.' || part === '..' || (part === '' && at < page.length - 1))) return undefined;
  return computer;
};
