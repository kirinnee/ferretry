/**
 * What each signed-in login's store holds, read now (`store-kind.ts` says the word). The text of a store exists inside these functions,
 * for one read; a read that fails is `unclear` and says nothing of why.
 */
import { join } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';
import type { StoreKind } from '../../../contract/index.ts';
import type { CredentialEntry, CredentialEmailSource } from '../../lib/credentials/credentials-service.ts';
import type { CredentialStoreResolution, StoredCredentialResolution } from '../../lib/credentials/credentials.ts';
import { keychainKind, kindOfStore } from '../../lib/credentials/store-kind.ts';
import { byHarness, type HarnessKind, isKind } from '../../lib/shared/harness.ts';
import type { CredentialMaterial } from '../../lib/shared/identity.ts';
import { MAX_ACCOUNT_FILE_BYTES, MAX_SIGN_IN_FILE_BYTES } from './host-claude-file.ts';

export interface StoreKindPorts {
  readonly roots: Pick<RootsPort, 'harnessFile'>;
  readonly userHome: () => string;
  /** Where a sign-in may lie in the keychain (a Mac). */
  readonly hasKeychain: () => boolean;
  readonly entries: () => Promise<readonly CredentialEntry[]>;
  /** The stores Ferretry keeps. */
  readonly owned: {
    material(resolution: StoredCredentialResolution): Promise<CredentialMaterial>;
    accountText(source: CredentialEmailSource): Promise<string | undefined>;
  };
  readonly accountSource: (entry: CredentialEntry) => CredentialEmailSource | undefined;
}

/** One of the person's own files, whole; nothing when it is not there. One larger than it can be throws. */
async function hostText({ roots }: StoreKindPorts, path: string, limit: number): Promise<string | undefined> {
  const file = roots.harnessFile(path);
  const stat = await file.stat();
  if (stat === undefined) return undefined;
  if (stat.size > limit) throw new Error('larger than such a file can be');
  return await file.readText(limit);
}

const hostSignIn = (home: string, harness: HarnessKind): string =>
  byHarness(harness, {
    claude: () => join(home, '.claude', '.credentials.json'),
    codex: () => join(home, '.codex', 'auth.json'),
  });

async function materialOf(ports: StoreKindPorts, resolution: CredentialStoreResolution): Promise<CredentialMaterial> {
  if (resolution.store !== 'host') {
    if (resolution.store === 'environment' || 'unavailable' in resolution)
      return { outcome: 'unreadable', reason: 'it has no store' };
    return await ports.owned.material(resolution);
  }
  const text = await hostText(ports, hostSignIn(ports.userHome(), resolution.harness), MAX_SIGN_IN_FILE_BYTES);
  const blob = text?.trim() ?? '';
  return blob === '' ? { outcome: 'absent' } : { outcome: 'found', blob };
}

async function kindOf(ports: StoreKindPorts, entry: CredentialEntry): Promise<StoreKind> {
  const { resolution } = entry;
  try {
    const kind = kindOfStore(resolution.harness, await materialOf(ports, resolution));
    if (kind !== 'none' || !isKind(resolution.harness, 'claude') || !ports.hasKeychain()) return kind;
    const source = ports.accountSource(entry);
    const account =
      resolution.store === 'ferretry'
        ? source && (await ports.owned.accountText(source))
        : await hostText(ports, join(ports.userHome(), '.claude.json'), MAX_ACCOUNT_FILE_BYTES);
    return keychainKind(kind, account);
  } catch {
    return 'unclear';
  }
}

/** The word for each login that is signed in rather than given by variables, by login id. */
export const readSignInKinds = async (ports: StoreKindPorts): Promise<Readonly<Record<string, StoreKind>>> =>
  Object.fromEntries(
    await Promise.all(
      (await ports.entries())
        .filter(({ resolution }) => resolution.store !== 'environment')
        .map(async entry => [entry.id, await kindOf(ports, entry)] as const),
    ),
  );
