import {
  keychainDidNotAnswer,
  keyTextOrRefuse,
  type KeyCommand,
  type VaultKeySource,
} from '../../lib/secrets/key-source.ts';

/** The keychain item's service name; the account is the daemon's id, so two daemons on one login never share an item. */
export const KEYCHAIN_SERVICE = 'ferretry-vault';
/** `security` exits 44 for "The specified item could not be found in the keychain." */
const NOT_FOUND = 44;

const toHex = (base64: string): string => Buffer.from(base64, 'base64').toString('hex');
const toBase64 = (hex: string): string => Buffer.from(hex, 'hex').toString('base64');

/**
 * The key in the macOS login keychain (`/usr/bin/security`).
 *
 * WRITE: `security -i` reads its commands from STDIN, so `add-generic-password -U … -w <hex>` is a line we write to the
 * child's standard input and the key is never in argv (`ps`), never in the environment, never in a log. `-U` updates an
 * item that is already there, so a retried migration overwrites rather than failing on a duplicate.
 *
 * READ: `find-generic-password -s … -a … -w` prints the hex on stdout. The service and account carry no secret. A
 * locked keychain or a refused prompt exits non-zero with something other than 44: that is "did not answer", never
 * "absent".
 */
export class MacosKeychainKeySource implements VaultKeySource {
  readonly location = 'macos-keychain' as const;

  constructor(
    private readonly program: string,
    private readonly account: string,
    private readonly run: KeyCommand,
  ) {}

  describe(): string {
    return 'the macOS Keychain';
  }

  async read(): Promise<string | undefined> {
    const result = await this.run(
      this.program,
      ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', this.account, '-w'],
      undefined,
    ).catch((error: unknown) => {
      throw keychainDidNotAnswer(this, error instanceof Error ? error.message : 'it could not be asked');
    });
    if (result.exitCode === NOT_FOUND) return undefined;
    if (result.exitCode !== 0) throw keychainDidNotAnswer(this, `security exited ${String(result.exitCode)}`);
    const hex = result.stdout.trim();
    if (!/^[0-9a-f]{64}$/u.test(hex))
      throw keychainDidNotAnswer(this, 'it answered something that is not the vault key');
    return keyTextOrRefuse(this, toBase64(hex));
  }

  async write(text: string): Promise<void> {
    const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${this.account} -w ${toHex(text.trim())}\n`;
    const result = await this.run(this.program, ['-i'], command).catch((error: unknown) => {
      throw keychainDidNotAnswer(this, error instanceof Error ? error.message : 'it could not be asked');
    });
    if (result.exitCode !== 0) throw keychainDidNotAnswer(this, `security exited ${String(result.exitCode)}`);
  }
}
