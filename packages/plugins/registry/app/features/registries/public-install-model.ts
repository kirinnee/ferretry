/** Pasted addresses are locators only. The daemon obtains and verifies every byte of the later review. */
import type { RegistryPublicLocator, RegistryPublicOpened } from '../../../contract/wire/index.ts';
import {
  GitHubCommitSchema,
  GitHubNamedRefSchema,
  GitHubFolderPathSchema,
  GitHubRepositorySchema,
} from '../../../contract/github.ts';
import { daemonSettingsHref } from '@ferretry/app';

export const PUBLIC_LISTING_NOTE = 'Public listing. Nobody at Ferretry checked it.';
export const PUBLIC_MCP_REVIEW_NOTE = 'It is installed switched off. Turn it on for a runtime in Settings > MCP.';
export const QUERY_OMITTED_NOTE = 'Address shown without its query.';
export const CODE_REGISTRY_NOTE =
  'Code plugins require a registry you joined; they cannot be installed through a public address.';

type AddressRead =
  | { readonly ok: true; readonly locator: RegistryPublicLocator; readonly queryOmitted: boolean }
  | { readonly ok: false; readonly sentence: string };
const no = (sentence: string): AddressRead => ({ ok: false, sentence });

export function publicAddress(text: string): AddressRead {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return no('Enter an HTTPS address for a GitHub skill folder, SKILL.md or signed export.');
  }
  if (
    text.length > 8192 ||
    url.protocol !== 'https:' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  )
    return no('Use an HTTPS address on port 443 without credentials or a fragment.');
  if (url.hostname !== 'github.com' && url.hostname !== 'raw.githubusercontent.com')
    return { ok: true, locator: { type: 'https', url: url.href }, queryOmitted: false };
  let parts: string[];
  try {
    parts = url.pathname
      .slice(1)
      .split('/')
      .map(part => decodeURIComponent(part));
  } catch {
    return no('This GitHub address has an unreadable folder path.');
  }
  const [owner = '', repo = ''] = parts;
  const raw = url.hostname === 'raw.githubusercontent.com';
  const mode = raw ? 'blob' : parts[2];
  const ref = parts[raw ? 2 : 3] ?? '';
  const path = parts.slice(raw ? 3 : 4);
  if (
    !GitHubRepositorySchema.safeParse(`${owner}/${repo}`).success ||
    !(GitHubCommitSchema.safeParse(ref).success || GitHubNamedRefSchema.safeParse(ref).success) ||
    !['tree', 'blob'].includes(mode ?? '')
  )
    return no("Open the skill's folder on GitHub, then paste that address.");
  if (mode === 'blob') {
    if (path.pop() !== 'SKILL.md') return no("Open the skill's folder on GitHub, then paste that address.");
  }
  if (path.at(-1) === '') path.pop();
  const folder = path.join('/');
  if (!GitHubFolderPathSchema.safeParse(folder).success) return no('This is not a supported GitHub skill folder path.');
  return { ok: true, locator: { type: 'github', owner, repo, ref, path: folder }, queryOmitted: url.search !== '' };
}

/** A query may authorize a new download: keep it privately for that request, never echo it as source metadata. */
export function reviewLocator(
  original: RegistryPublicLocator,
  opened: RegistryPublicOpened,
  index: number,
): RegistryPublicLocator {
  const locator = original.type === 'https' ? original : opened.locator;
  const itemId = opened.items[index]?.itemId;
  return locator.type === 'https' && itemId !== undefined ? { ...locator, itemId } : locator;
}

export function publicBranchNote(
  original: RegistryPublicLocator | null,
  opened: RegistryPublicOpened | null,
): string | undefined {
  if (
    original?.type !== 'github' ||
    !GitHubNamedRefSchema.safeParse(original.ref).success ||
    opened?.locator.type !== 'github'
  )
    return undefined;
  return `${original.ref}, at commit ${opened.locator.ref.slice(0, 7)}`;
}

export const storedMcpHref = (daemon: string, name: string): string =>
  `${daemonSettingsHref(daemon, 'mcp')}?stored=${encodeURIComponent(name)}`;
