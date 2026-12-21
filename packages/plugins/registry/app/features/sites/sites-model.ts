/** Words and validated choices for the site's add and make screens. */
import { DaemonCallError } from '@ferretry/app';
import { SiteNamespaceSchema, SITE_LEDGER_FILE, type SiteFile } from '../../../contract/wire/registry-site.ts';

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

/** Daemon refusals are already written for a person. Transport exceptions may contain private data. */
export const siteFailure = (error: unknown): string =>
  error instanceof DaemonCallError ? error.message : 'This machine could not be reached. Reconnect, then try again.';
