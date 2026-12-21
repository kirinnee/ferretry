/** An SSH key account's world in memory: the real directory and vault over fake stores, and fake tools for ssh-keygen and ssh-keyscan. */
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';
import { SshKeyService, type SshKeyTools } from '../../../daemon/lib/ssh-keys/service.ts';
import { AccountDirectory, AccountVault, LoginStoreLock } from '../daemon/lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from '../daemon/support.ts';
import type { HostKey } from '../../../contract/routes/index.ts';

/** A host key the way a server shows it: the blob of a fresh key, with its fingerprint. */
export function aHostKey(): HostKey {
  const made = generateEd25519('host');
  return {
    type: 'ssh-ed25519',
    key: made.publicKey.split(' ')[1] as string,
    fingerprint: made.fingerprint,
  };
}

export function sshWorld(
  options: {
    readonly servers?: Record<string, readonly HostKey[]>;
    readonly sameId?: boolean;
    readonly onScan?: () => Promise<void>;
  } = {},
) {
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const lock = new LoginStoreLock();
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK, { lock });
  const vault = new AccountVault(index, sealed, cipher, { lock, clock: CLOCK });
  const shown = { ...options.servers };
  const changed: string[] = [];
  const tools: SshKeyTools = {
    // The "ssh-keygen -y" of this world: a private key that reads `FAKE-PRIVATE <public key line>`.
    publicKeyOf: async privateKey => /^FAKE-PRIVATE (.+)\n/u.exec(privateKey)?.[1],
    scan: async host => {
      await options.onScan?.();
      const keys = shown[host];
      if (keys === undefined) throw new Error(`${host} showed no host key`);
      return keys;
    },
    generate: comment => generateEd25519(comment),
  };
  let next = 0;
  const keys = new SshKeyService({
    accounts: directory,
    tools,
    keyChanged: key => {
      changed.push(key);
    },
    newServerId: () => (options.sameId === true ? 'ss_00000000' : `ss_${(next++).toString(16).padStart(8, '0')}`),
    nowIso: () => '2026-12-21T09:00:00.000Z',
  });
  return { index, sealed, directory, vault, keys, changed, shown };
}

/** A key a person could paste in this world, and its public line. */
export function pasteable() {
  const made = generateEd25519('pasted');
  return { privateKey: `FAKE-PRIVATE ${made.publicKey}\n${'x'.repeat(50)}`, made };
}
