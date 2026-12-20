import {
  keychainDidNotAnswer,
  keyTextOrRefuse,
  type KeyCommand,
  type VaultKeySource,
} from '../../lib/secrets/key-source.ts';

export const SECRET_SERVICE_NAME = 'ferretry-vault';

/**
 * The key in the freedesktop Secret Service (GNOME Keyring, KWallet) through `secret-tool`.
 *
 * WRITE: `secret-tool store --label … service ferretry-vault daemon <id>` reads the secret from STDIN, so the key is
 * never in argv or the environment. LOOKUP: `secret-tool lookup service ferretry-vault daemon <id>` prints the secret.
 *
 * `secret-tool lookup` exits 1 both for "no such item" and for a failure; a failure also writes a line to stderr, so an
 * empty stderr with an empty stdout is "absent" and anything else is "did not answer". A keyring that is locked pops a
 * prompt and blocks: the caller's timeout turns that into "did not answer" too.
 */
export class SecretServiceKeySource implements VaultKeySource {
  readonly location = 'secret-service' as const;

  constructor(
    private readonly program: string,
    private readonly daemon: string,
    private readonly run: KeyCommand,
  ) {}

  describe(): string {
    return 'the Secret Service keyring';
  }

  async read(): Promise<string | undefined> {
    const result = await this.run(
      this.program,
      ['lookup', 'service', SECRET_SERVICE_NAME, 'daemon', this.daemon],
      undefined,
    ).catch((error: unknown) => {
      throw keychainDidNotAnswer(this, error instanceof Error ? error.message : 'it could not be asked');
    });
    if (result.exitCode === 1 && result.stdout.trim() === '' && result.stderr.trim() === '') return undefined;
    if (result.exitCode !== 0) throw keychainDidNotAnswer(this, `secret-tool exited ${String(result.exitCode)}`);
    return keyTextOrRefuse(this, result.stdout);
  }

  async write(text: string): Promise<void> {
    const result = await this.run(
      this.program,
      ['store', '--label', 'Ferretry vault key', 'service', SECRET_SERVICE_NAME, 'daemon', this.daemon],
      text.trim(),
    ).catch((error: unknown) => {
      throw keychainDidNotAnswer(this, error instanceof Error ? error.message : 'it could not be asked');
    });
    if (result.exitCode !== 0) throw keychainDidNotAnswer(this, `secret-tool exited ${String(result.exitCode)}`);
  }
}
