/** The browser's folder port. The contract alone decides whether the folder may be written. */
import {
  planSiteWrite,
  type SiteFolderEntry,
  type SiteFolderView,
  type SiteWritePlan,
} from '../../../contract/site-folder.ts';
import {
  SITE_LEDGER_FILE,
  SITE_LIST_FILE,
  SITE_README_FILE,
  SITE_SIGNED_FILE,
  type SiteFile,
} from '../../../contract/wire/registry-site.ts';
import { reviewFiles } from './sites-model.ts';

export interface SiteFileHandle {
  readonly kind: 'file';
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<{ write(text: string): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
}

export interface SiteDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  entries(): AsyncIterable<[string, SiteDirectoryHandle | SiteFileHandle]>;
  getDirectoryHandle(name: string, options: { create: true }): Promise<SiteDirectoryHandle>;
  getFileHandle(name: string, options: { create: true }): Promise<SiteFileHandle>;
}

export type SiteDirectoryPicker = (options: { mode: 'readwrite' }) => Promise<SiteDirectoryHandle>;

/** Capability detection, never a browser-name check. Invoke the picker in the original button press. */
export function browserDirectoryPicker(): SiteDirectoryPicker | undefined {
  const page = window as unknown as { showDirectoryPicker?: SiteDirectoryPicker };
  return page.showDirectoryPicker?.bind(window);
}

export async function siteFolderView(directory: SiteDirectoryHandle): Promise<SiteFolderView> {
  const entries: SiteFolderEntry[] = [];
  const readable = new Map<string, SiteFileHandle>();
  for await (const [name, handle] of directory.entries()) {
    entries.push({ path: name, kind: handle.kind === 'file' ? 'file' : 'dir' });
    if (name === '.git') continue;
    if (handle.kind === 'file') readable.set(name, handle);
    else
      for await (const [child, nested] of handle.entries()) {
        const path = `${name}/${child}`;
        entries.push({ path, kind: nested.kind === 'file' ? 'file' : 'dir' });
        if (nested.kind === 'file') readable.set(path, nested);
      }
  }
  return {
    entries,
    textOf: async path => {
      try {
        return await (await readable.get(path)?.getFile())?.text();
      } catch {
        return undefined;
      }
    },
  };
}

/** A failed write may leave some files; never delete or try to roll them back. Write the ledger only after the rest. */
export async function writeSiteFolder(
  directory: SiteDirectoryHandle,
  files: readonly SiteFile[],
): Promise<SiteWritePlan> {
  const allowed = new Set<string>([SITE_LIST_FILE, SITE_SIGNED_FILE, SITE_README_FILE, SITE_LEDGER_FILE]);
  if (files.some(file => !allowed.has(file.path)))
    return {
      ok: false,
      sentence: 'This preview names an unexpected file. Review the site again.',
      names: files.filter(file => !allowed.has(file.path)).map(file => file.path),
    };
  const plan = await planSiteWrite(await siteFolderView(directory), files);
  if (!plan.ok) return plan;
  const version = await directory.getDirectoryHandle('v0.1', { create: true });
  for (const file of reviewFiles(plan.files)) {
    const handle =
      file.path === SITE_LIST_FILE
        ? await version.getFileHandle('servers', { create: true })
        : await directory.getFileHandle(file.path, { create: true });
    const writer = await handle.createWritable();
    try {
      await writer.write(file.text);
      await writer.close();
    } catch (error) {
      // Release the browser's file lock; an abort refusal must not hide the original write failure.
      await writer.abort().catch(() => undefined);
      throw error;
    }
  }
  return plan;
}
