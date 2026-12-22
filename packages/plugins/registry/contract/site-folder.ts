/**
 * WHEN A MADE SITE MAY BE WRITTEN INTO A FOLDER, decided in one place so the terminal and the app can never disagree.
 * Pure: the writer (`fy registry site --out`, or the browser's folder picker) tells it what the folder holds and how to
 * hash a file; it answers which files may be written or which names stand in the way. It never deletes, never follows a
 * link and never judges a name it was not shown.
 *
 * - An EMPTY folder is written. A `.git` folder beside nothing else is fine: that is a repository ready to push from.
 * - A folder this feature wrote before holds `.ferretry-site.json`, a ledger of NAMES AND HASHES only. Its files may be
 *   written again if each still hashes to what the ledger says; one somebody changed is refused BY NAME.
 * - Anything else in the folder is refused by name: nothing is overwritten that this feature did not write.
 */
import { z } from 'zod';
import { SITE_LEDGER_FILE, type SiteFile } from './wire/registry-site.ts';

export const SITE_LEDGER_FORMAT = 'ferretry-site' as const;

export const SiteLedgerSchema = z.strictObject({
  format: z.literal(SITE_LEDGER_FORMAT),
  version: z.literal(1),
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(64), sha256: z.string().regex(/^[0-9a-f]{64}$/u) }))
    .max(8),
});
export type SiteLedger = z.infer<typeof SiteLedgerSchema>;

/** One thing the folder holds, by path from the folder. A link is named so it can be refused; it is never opened. */
export interface SiteFolderEntry {
  readonly path: string;
  readonly kind: 'file' | 'dir' | 'link';
}

export interface SiteFolderView {
  /** Every entry down to two levels, `.git`'s own contents left out. */
  readonly entries: readonly SiteFolderEntry[];
  /** The bytes of one file of the folder as text; `undefined` when it cannot be read. */
  textOf(path: string): Promise<string | undefined>;
}

export type SiteWritePlan =
  | { readonly ok: true; readonly files: readonly SiteFile[] }
  | { readonly ok: false; readonly sentence: string; readonly names: readonly string[] };

const sha256Hex = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

/** The ledger text for these files (the ledger itself is never listed in it). */
export async function siteLedgerText(files: readonly SiteFile[]): Promise<string> {
  const listed = await Promise.all(
    files
      .filter(file => file.path !== SITE_LEDGER_FILE)
      .map(async file => ({ path: file.path, sha256: await sha256Hex(file.text) })),
  );
  return `${JSON.stringify({ format: SITE_LEDGER_FORMAT, version: 1, files: listed }, null, 2)}\n`;
}

const refuse = (sentence: string, names: readonly string[]): SiteWritePlan => ({
  ok: false,
  sentence,
  names: names.slice(0, 8),
});

export async function planSiteWrite(view: SiteFolderView, files: readonly SiteFile[]): Promise<SiteWritePlan> {
  const entries = view.entries.filter(entry => entry.path !== '.git');
  const links = entries.filter(entry => entry.kind === 'link').map(entry => entry.path);
  if (links.length > 0)
    return refuse('This folder holds a link, and a link is never followed. Choose another folder.', links);
  if (entries.length === 0) return { ok: true, files };
  const ledgerText = entries.some(entry => entry.path === SITE_LEDGER_FILE)
    ? await view.textOf(SITE_LEDGER_FILE)
    : undefined;
  if (ledgerText === undefined)
    return refuse(
      'This folder is not empty and was not made by this feature. Choose an empty folder.',
      entries.map(entry => entry.path),
    );
  let ledger: SiteLedger;
  try {
    ledger = SiteLedgerSchema.parse(JSON.parse(ledgerText));
  } catch {
    return refuse(`${SITE_LEDGER_FILE} cannot be read, so nothing in this folder can be told from your own files.`, [
      SITE_LEDGER_FILE,
    ]);
  }
  const known = new Set<string>([SITE_LEDGER_FILE, ...ledger.files.map(file => file.path)]);
  const strangers = entries.filter(
    entry =>
      !known.has(entry.path) &&
      !(entry.kind === 'dir' && ledger.files.some(file => file.path.startsWith(`${entry.path}/`))),
  );
  if (strangers.length > 0)
    return refuse(
      'This folder holds files this feature did not write, and none is overwritten.',
      strangers.map(entry => entry.path),
    );
  const changed: string[] = [];
  for (const listed of ledger.files) {
    if (!entries.some(entry => entry.path === listed.path && entry.kind === 'file')) continue;
    const text = await view.textOf(listed.path);
    if (text === undefined || (await sha256Hex(text)) !== listed.sha256) changed.push(listed.path);
  }
  if (changed.length > 0)
    return refuse('These files were changed after they were written, so none is overwritten.', changed);
  return { ok: true, files };
}
