import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import type { LinkKeyVault } from '../lib/registry-links/ports.ts';
import { RegistryLinkRefusal } from '../lib/registry-links/refusal.ts';
import { documentProblem } from '../lib/registry-members/document.ts';
import { RegistryInstallStateError } from '../lib/registry-installs/store.ts';
import { RegistryMemberRefusal } from '../lib/registry-members/refusal.ts';
import { RegistryRefusal } from '../lib/shared-registries/refusal.ts';

/**
 * What a stored document says when it cannot be used: each store keeps the refusal class, code, status and words
 * today's store spoke, because a caller catches that class and a person reads that sentence. A damaged file is never
 * read as an empty one.
 */
export interface DocumentDamage {
  /** The file is there but cannot be read (it is not the declared format, or the bytes are unreadable). */
  unreadable(file: string): Error;
  /** The file reads, but is not the document this daemon writes. `problem` is the first thing wrong, in words. */
  invalid(file: string, problem: string | null): Error;
  /** A document that breaks a rule of its file is refused before anything is written. */
  unwritable(file: string, problem: string | null): Error;
}

const unreadableWhy = 'it is not JSON';
const malformed = (problem: string | null): string => problem ?? 'it is malformed';

/** `links.json`: a `links_store_damaged` link refusal (500), with today's remedy. */
export const linksDamage: DocumentDamage = {
  unreadable: file =>
    new RegistryLinkRefusal(
      'links_store_damaged',
      `${file} cannot be read: ${unreadableWhy}. Nothing was changed. Restore the file from a backup, or move it aside to start with no links.`,
    ),
  invalid: (file, problem) =>
    new RegistryLinkRefusal(
      'links_store_damaged',
      `${file} cannot be read: ${malformed(problem)}. Nothing was changed. Restore the file from a backup, or move it aside to start with no links.`,
    ),
  unwritable: (file, problem) =>
    new RegistryLinkRefusal(
      'links_store_damaged',
      `${file} was not written: ${malformed(problem)}. Nothing was changed.`,
    ),
};

/** `members.json` and `shares.json`: a `store_damaged` member refusal (500). */
export const membersDamage: DocumentDamage = {
  unreadable: file =>
    new RegistryMemberRefusal(
      'store_damaged',
      `${file} cannot be read: ${unreadableWhy}. Nothing was changed. Restore the file from a backup, or move it aside to start with nobody shared with.`,
    ),
  invalid: (file, problem) =>
    new RegistryMemberRefusal(
      'store_damaged',
      `${file} cannot be read: ${malformed(problem)}. Nothing was changed. Restore the file from a backup, or move it aside to start with nobody shared with.`,
    ),
  unwritable: (file, problem) =>
    new RegistryMemberRefusal('store_damaged', `${file} was not written: ${malformed(problem)}. Nothing was changed.`),
};

/** `registries.json`: a `store_damaged` registry refusal (500). */
export const registriesDamage: DocumentDamage = {
  unreadable: file =>
    new RegistryRefusal(
      'store_damaged',
      `${file} cannot be read: ${unreadableWhy}. Nothing was changed. Restore the file from a backup, or move it aside to start with no registries.`,
    ),
  invalid: (file, problem) =>
    new RegistryRefusal(
      'store_damaged',
      `${file} cannot be read: ${malformed(problem)}. Nothing was changed. Restore the file from a backup, or move it aside to start with no registries.`,
    ),
  unwritable: (file, problem) =>
    new RegistryRefusal('store_damaged', `${file} was not written: ${malformed(problem)}. Nothing was changed.`),
};

/** `installs.json` and the install preferences: a `RegistryInstallStateError` (500 `registry_installs_unreadable`). */
export const installsDamage = (what: 'install' | 'preference' | 'pull', records: string): DocumentDamage => ({
  unreadable: file => new RegistryInstallStateError(`${file} is not JSON, so no ${what} was changed`),
  invalid: file =>
    new RegistryInstallStateError(
      `${file} is not a record of ${records} this daemon writes, so no ${what} was changed`,
    ),
  unwritable: file =>
    new RegistryInstallStateError(
      `${file} is not a record of ${records} this daemon writes, so no ${what} was changed`,
    ),
});

/** The kernel enforces the declared format and atomic write; the domain still checks its own shape. */
export function documentStore<T>(
  state: StatePort,
  file: StateFileDef,
  schema: z.ZodType<T>,
  empty: T,
  damage: DocumentDamage,
) {
  return {
    async read(): Promise<T> {
      const result = await state.read<unknown>(file);
      if (!result.ok) throw damage.unreadable(file.path);
      if (result.value === undefined) return empty;
      const checked = schema.safeParse(result.value);
      if (!checked.success) throw damage.invalid(file.path, documentProblem(checked));
      return checked.data;
    },
    async write(value: T): Promise<void> {
      const checked = schema.safeParse(value);
      if (!checked.success) throw damage.unwritable(file.path, documentProblem(checked));
      await state.write(file, checked.data);
    },
  };
}

export function blobStore(state: StatePort, file: StateFileDef) {
  const name = (digest: string) => {
    if (!/^sha256:[0-9a-f]{64}$/u.test(digest))
      throw new RegistryRefusal('store_damaged', 'a frozen item is listed under a digest that is not a sha256.');
    return digest.slice(7);
  };
  return {
    async get(digest: string): Promise<string | undefined> {
      const read = await state.read<Uint8Array>(file as StateFileDef<string, Uint8Array>, name(digest));
      if (!read.ok)
        throw new RegistryRefusal('store_damaged', 'a frozen registry item cannot be read. Nothing was changed.');
      return read.value === undefined ? undefined : new TextDecoder('utf-8', { fatal: true }).decode(read.value);
    },
    async put(digest: string, text: string): Promise<void> {
      await state.write(file, text, name(digest));
    },
  };
}

/** The vault owns sealing, 0600 and AAD. A failure never prints the key or returns an empty replacement. */
export function linkKeyVault(sealed: SealedDocumentHandle): LinkKeyVault {
  const damaged = (linkId: string) =>
    new RegistryLinkRefusal(
      'links_store_damaged',
      `The stored key of link ${linkId} did not authenticate under this vault key.`,
    );
  return {
    async put(linkId, key) {
      try {
        await sealed.put(linkId, key);
      } catch {
        throw damaged(linkId);
      }
    },
    async open(linkId) {
      try {
        return await sealed.get(linkId);
      } catch {
        throw damaged(linkId);
      }
    },
    async forget(linkId) {
      try {
        await sealed.delete(linkId);
      } catch {
        throw damaged(linkId);
      }
    },
  };
}

/** `sites.json`: the addresses of the marketplace sites read for Find. A damaged file reads as no sites. */
export const sitesDamage: DocumentDamage = {
  unreadable: file => new Error(`${file} cannot be read: it is not JSON.`),
  invalid: (file, problem) => new Error(`${file} cannot be read: ${malformed(problem)}.`),
  unwritable: (file, problem) => new Error(`${file} was not written: ${malformed(problem)}.`),
};

/** `first-seen.json`: when each undated public item was first seen. A damaged file reads as nothing seen (waits restart). */
export const firstSeenDamage: DocumentDamage = {
  unreadable: file => new Error(`${file} cannot be read: it is not JSON.`),
  invalid: (file, problem) => new Error(`${file} cannot be read: ${malformed(problem)}.`),
  unwritable: (file, problem) => new Error(`${file} was not written: ${malformed(problem)}.`),
};
