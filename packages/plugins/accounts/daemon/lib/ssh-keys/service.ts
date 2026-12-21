/**
 * THE OWNER'S SIDE OF AN SSH KEY ACCOUNT (W3-3b): put the key (pasted, or made here), add a server, look at the host keys it
 * shows, and pin one the owner confirmed. Every write is the owner's (the routes refuse a ferret before the body is read), and
 * nothing here answers a private key: it is sealed on arrival, and the only thing that ever opens it is the agent loader.
 *
 * A host key is pinned only by {@link SshKeyService.pinHostKey}, which takes the fingerprint the owner confirmed and looks at the
 * server AGAIN: it pins the key that has exactly that fingerprint and nothing else. A server that now shows another key pins
 * nothing and says so. A ferret has no route here, so a host key is never trusted on first use by one.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { GeneratedKey } from '../../../contract/ssh-agents.ts';
import {
  type AccountId,
  type AccountSummary,
  type HostKey,
  MAX_SSH_HOST_KEYS,
  MAX_SSH_SERVERS,
  parseSshTarget,
  type PutSshKeyRequest,
  type SshHostKeysSeen,
  type SshKeyRecord,
  type SshServerId,
  type SshServerRecord,
  targetOf,
} from '../../../contract/routes/index.ts';
import { type AccountDirectory, LoginEntryError } from '../accounts.ts';
import { fingerprintOfPublicKey } from './fingerprint.ts';

/** What names one SSH key account's agent: `ak-` and 16 hex characters of the account's immutable key (short: a unix socket path is). */
export const sshAgentKey = (accountKey: string): string =>
  `ak-${createHash('sha256').update(accountKey).digest('hex').slice(0, 16)}`;

/** The programs and facts the service needs from outside: a public key from a private one, a look at a server, a fresh key. */
export interface SshKeyTools {
  /** The one-line public key of an unencrypted private key (`ssh-keygen -y`, the key on stdin), or `undefined` when it is not one ssh can use. */
  publicKeyOf(privateKey: string): Promise<string | undefined>;
  /** The host keys a server shows now (`ssh-keyscan`). Throws a sentence when it cannot be reached. */
  scan(host: string, port: number | undefined): Promise<readonly HostKey[]>;
  generate(comment: string): GeneratedKey;
}

export interface SshKeyServiceDeps {
  readonly accounts: Pick<AccountDirectory, 'changeSsh' | 'sshAccounts'>;
  readonly tools: SshKeyTools;
  /** A key left or changed: its agent must stop (the old key leaves memory with it). */
  readonly keyChanged: (accountKey: string) => void | Promise<void>;
  readonly newServerId?: () => SshServerId;
  readonly nowIso: () => string;
}

const randomServerId = (): SshServerId => `ss_${randomBytes(4).toString('hex')}`;

/** An OpenSSH key file ends with one newline; `ssh-add -` reads a file's worth from stdin. */
const asKeyFile = (text: string): string => `${text.replace(/\r\n/gu, '\n').trim()}\n`;

export class SshKeyService {
  constructor(private readonly deps: SshKeyServiceDeps) {}

  /** Seals the key the owner pasted, or one made here. The private half goes into the seal and nowhere else. */
  async putKey(id: AccountId, request: PutSshKeyRequest): Promise<AccountSummary> {
    let privateKey: string;
    let publicKey: string;
    if ('make' in request) {
      const made = this.deps.tools.generate(`ferretry-${id.toLowerCase()}`);
      privateKey = made.privateKey;
      publicKey = made.publicKey;
    } else {
      privateKey = asKeyFile(request.privateKey);
      const derived = await this.deps.tools.publicKeyOf(privateKey);
      if (derived === undefined)
        throw new LoginEntryError(
          'invalid_change',
          'That is not a private key Ferretry can use: paste an OpenSSH or PEM private key with no passphrase.',
        );
      publicKey = derived;
    }
    const fingerprint = fingerprintOfPublicKey(publicKey);
    if (fingerprint === undefined) throw new LoginEntryError('invalid_change', 'that public key could not be read');
    let accountKey = '';
    const summary = await this.deps.accounts.changeSsh(id, async (held, seal, key) => {
      accountKey = key;
      return {
        seal: await seal(privateKey),
        publicKey: publicKey.trim(),
        fingerprint,
        servers: held?.servers ?? [],
      } satisfies SshKeyRecord;
    });
    // A key that was loaded in the account's agent is the old one now: the agent ends and the next use loads the new one.
    await this.deps.keyChanged(accountKey);
    return summary;
  }

  /** Adds `user@host[:port]`. Its host key is NOT pinned: that is {@link pinHostKey}, after the owner has looked. */
  async addServer(id: AccountId, target: string): Promise<AccountSummary> {
    const parsed = parseSshTarget(target);
    if (parsed === undefined)
      throw new LoginEntryError('invalid_change', 'a server is written user@host, or user@host:port');
    return await this.deps.accounts.changeSsh(id, held => {
      if (held === undefined) throw new LoginEntryError('no_such_field', 'put the key on this account first');
      if (held.servers.length >= MAX_SSH_SERVERS)
        throw new LoginEntryError('invalid_change', `an account keeps at most ${String(MAX_SSH_SERVERS)} servers`);
      if (held.servers.some(server => targetOf(server) === targetOf(parsed)))
        throw new LoginEntryError('invalid_change', `${targetOf(parsed)} is already one of this account's servers`);
      const taken = new Set(held.servers.map(server => server.id));
      let serverId = (this.deps.newServerId ?? randomServerId)();
      while (taken.has(serverId)) serverId = randomServerId();
      return { ...held, servers: [...held.servers, { id: serverId, ...parsed }] };
    });
  }

  async removeServer(id: AccountId, server: SshServerId): Promise<AccountSummary> {
    return await this.deps.accounts.changeSsh(id, held => {
      if (held === undefined || !held.servers.some(each => each.id === server))
        throw new LoginEntryError('no_such_field', `there is no server ${server} on this account`);
      return { ...held, servers: held.servers.filter(each => each.id !== server) };
    });
  }

  /** The host keys the server shows NOW, for the owner to compare with what they trust. Pins nothing. */
  async lookAtHostKeys(id: AccountId, server: SshServerId): Promise<SshHostKeysSeen> {
    const found = await this.#serverOf(id, server);
    const seen = await this.#scan(found);
    return { server, seen };
  }

  /**
   * Pins the host key whose fingerprint the owner confirmed. The server is looked at again: the key is pinned only when it is
   * still shown, so what is stored is what the owner confirmed, and one that changed in between pins nothing.
   */
  async pinHostKey(id: AccountId, server: SshServerId, fingerprint: string): Promise<AccountSummary> {
    const found = await this.#serverOf(id, server);
    const key = (await this.#scan(found)).find(each => each.fingerprint === fingerprint);
    if (key === undefined)
      throw new LoginEntryError(
        'invalid_change',
        'That server no longer shows the key you confirmed, so nothing was pinned. Look at it again.',
      );
    return await this.deps.accounts.changeSsh(id, held => {
      const at = held?.servers.find(each => each.id === server);
      if (held === undefined || at === undefined)
        throw new LoginEntryError('no_such_field', `there is no server ${server} on this account`);
      // One key per type: pinning another of the same type replaces it, so a key the server rotated is the owner's fresh yes.
      const kept = (at.hostKeys ?? []).filter(each => each.type !== key.type);
      const hostKeys = [...kept, key].slice(-MAX_SSH_HOST_KEYS);
      const pinned: SshServerRecord = { ...at, hostKeys, pinnedAt: this.deps.nowIso() };
      return { ...held, servers: held.servers.map(each => (each.id === server ? pinned : each)) };
    });
  }

  async #serverOf(id: AccountId, server: SshServerId): Promise<SshServerRecord> {
    const account = (await this.deps.accounts.sshAccounts()).find(each => each.id === id);
    const found = account?.ssh.servers.find(each => each.id === server);
    if (found === undefined) throw new LoginEntryError('no_such_field', `there is no server ${server} on this account`);
    return found;
  }

  async #scan(server: SshServerRecord): Promise<readonly HostKey[]> {
    try {
      return await this.deps.tools.scan(server.host, server.port);
    } catch (error) {
      throw new LoginEntryError(
        'invalid_change',
        error instanceof Error ? error.message : `${targetOf(server)} could not be reached`,
      );
    }
  }
}
