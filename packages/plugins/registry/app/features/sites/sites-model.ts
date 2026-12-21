/** Words and validated choices for the site's add and make screens. */
import { DaemonCallError } from '@ferretry/app';
import {
  SiteNamespaceSchema,
  SITE_LEDGER_FILE,
  type SiteFile,
  type SiteOffers,
} from '../../../contract/wire/registry-site.ts';

export function namespaceProblem(value: string): string | null {
  const checked = SiteNamespaceSchema.safeParse(value);
  return checked.success ? null : checked.error.issues.map(issue => issue.message).join('. ');
}

/** Quote even a registry name containing shell punctuation; the folder is an explicit placeholder. */
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
export const siteCommand = (registry: string, namespace: string): string =>
  `fy registry site ${quote(registry)} --namespace ${quote(SiteNamespaceSchema.parse(namespace))} --out <folder>`;

/** Keep the ledger last in both review and write; all bytes still come from the one preview. */
export const reviewFiles = (files: readonly SiteFile[]): readonly SiteFile[] => [
  ...files.filter(file => file.path !== SITE_LEDGER_FILE),
  ...files.filter(file => file.path === SITE_LEDGER_FILE),
];

/** The heading over a will-install list: how many servers, and that it may be only the start of the site. */
export function offersHeading(offers: SiteOffers): string {
  if (offers.total === 0) return 'It lists no servers.';
  const count = offers.total === 1 ? '1 MCP server' : `${offers.total} MCP servers`;
  return offers.more ? `It offers at least ${count}, on its first page.` : `It offers ${count}.`;
}

/** How many offers the list names but does not draw. */
export const offersNotShown = (offers: SiteOffers): number => Math.max(0, offers.total - offers.offers.length);

/** Daemon refusals are already written for a person. Transport exceptions may contain private data. */
export const siteFailure = (error: unknown): string =>
  error instanceof DaemonCallError ? error.message : 'This machine could not be reached. Reconnect, then try again.';
