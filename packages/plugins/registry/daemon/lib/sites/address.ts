/**
 * WHAT A PERSON PASTES, AS THE ONE FILE IT NAMES. A marketplace site serves the official list answer at
 * `<base>/v0.1/servers`, a file with no ending, and only that file is read: nothing is tried instead.
 *
 * - `https://host/folder/` or `https://host/folder/v0.1/servers`: that folder's list file.
 * - `https://github.com/owner/repo` (or `…/tree/<branch>`): the repository's file at its branch, read as plain text from
 *   GitHub's raw host. A branch with a slash in its name cannot be told from a folder here, so it is refused.
 * - Anything else is refused with the sentence that says what is accepted. A query or a fragment is dropped (it can hold a
 *   credential), a user name, a password or a port is refused, and only `https://` on its own port is read.
 */
import { SITE_LIST_FILE, type SiteListId } from '../../../contract/wire/registry-site.ts';

export interface SiteAddress {
  readonly id: SiteListId;
  /** The host, plus the folder when there is one; for a GitHub repository `github.com/owner/repo`. */
  readonly name: string;
  /** The exact address of the list file, no query. */
  readonly listUrl: string;
  /** The only host that may answer: also for every redirect. */
  readonly host: string;
  /** What is kept to read it again: the address as it was accepted, without a query. */
  readonly source: string;
  /** What was pasted had a query or fragment, which is not kept. */
  readonly dropped: boolean;
}

export class SiteAddressRefused extends Error {}

const SAY =
  'Paste the https:// address of a site or folder that serves the standard MCP registry list (its v0.1/servers file), or of a GitHub repository that holds it.';
const refuse = (sentence = SAY): never => {
  throw new SiteAddressRefused(sentence);
};

const hex = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

const SEGMENT = /^[A-Za-z0-9._~%+@=-]{1,200}$/u;

export async function siteAddress(pasted: string): Promise<SiteAddress> {
  let url: URL;
  try {
    url = new URL(pasted.trim());
  } catch {
    return refuse();
  }
  if (url.protocol !== 'https:') return refuse('Only https:// addresses are read.');
  if (url.username !== '' || url.password !== '') return refuse('An address with a user name or password is not read.');
  if (url.port !== '') return refuse('Only the standard https port is read.');
  const dropped = url.search !== '' || url.hash !== '';
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(segment => segment !== '');
  if (!segments.every(segment => SEGMENT.test(segment))) return refuse();
  let listUrl: string;
  let name: string;
  let reader = host;
  let source: string;
  if (host === 'github.com' || host === 'www.github.com') {
    const [owner, repo, tree, ref, ...rest] = segments;
    if (owner === undefined || repo === undefined || (tree !== undefined && tree !== 'tree') || rest.length > 0)
      return refuse('Paste a GitHub repository address: github.com/owner/repo, or github.com/owner/repo/tree/branch.');
    if (tree === 'tree' && ref === undefined) return refuse();
    const bare = repo.replace(/\.git$/u, '');
    reader = 'raw.githubusercontent.com';
    listUrl = `https://${reader}/${owner}/${bare}/${ref ?? 'HEAD'}/${SITE_LIST_FILE}`;
    name = `github.com/${owner}/${bare}`;
    source = `https://github.com/${owner}/${bare}${ref === undefined ? '' : `/tree/${ref}`}`;
  } else {
    const [first, second] = segments.slice(-2);
    const folder = first === 'v0.1' && second === 'servers' ? segments.slice(0, -2) : segments;
    listUrl = `https://${host}/${[...folder, SITE_LIST_FILE].join('/')}`;
    name = [host, ...folder].join('/');
    source = listUrl;
  }
  return {
    id: `site:${(await hex(listUrl)).slice(0, 12)}` as SiteListId,
    name: name.slice(0, 80),
    listUrl,
    source,
    host: reader,
    dropped,
  };
}
