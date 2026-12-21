import {
  keychainDidNotAnswer,
  keyTextOrRefuse,
  type KeyCommand,
  type VaultKeySource,
} from '../../lib/secrets/key-source.ts';
import { SECRET_SERVICE_HELPER } from './secret-service-helper.ts';

/** Noninteractive Secret Service adapter. The verified Gio helper never unlocks or prompts; creation never replaces. */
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

  /** False ONLY for a service positively absent, never a failed lookup. */
  async available(): Promise<boolean> {
    return (await this.#request('read')).kind !== 'service-absent';
  }

  async read(): Promise<string | undefined> {
    const result = await this.#request('read');
    if (result.kind === 'service-absent') throw keychainDidNotAnswer(this, 'the backing service is gone');
    return result.kind === 'key' ? keyTextOrRefuse(this, result.text) : undefined;
  }

  async write(text: string): Promise<void> {
    const result = await this.#request('create', keyTextOrRefuse(this, text));
    if (result.kind !== 'stored') throw keychainDidNotAnswer(this, 'the backing service is gone');
  }

  async #request(
    operation: 'read' | 'create',
    stdin?: string,
  ): Promise<
    { readonly kind: 'service-absent' | 'empty' | 'stored' } | { readonly kind: 'key'; readonly text: string }
  > {
    const answer = await this.run(this.program, ['-c', SECRET_SERVICE_HELPER, operation, this.daemon], stdin).catch(
      () => {
        throw keychainDidNotAnswer(this, 'the helper could not be asked or timed out');
      },
    );
    if (answer.exitCode !== 0) throw keychainDidNotAnswer(this, 'the helper did not finish');
    let decoded: unknown;
    try {
      decoded = JSON.parse(answer.stdout);
    } catch {
      throw keychainDidNotAnswer(this, 'malformed helper answer');
    }
    if (decoded === null || typeof decoded !== 'object') throw keychainDidNotAnswer(this, 'malformed helper answer');
    const result = decoded as Record<string, unknown>;
    if (result.kind === 'service-absent') return { kind: 'service-absent' };
    if (operation === 'read' && result.kind === 'empty') return { kind: 'empty' };
    if (operation === 'create' && result.kind === 'stored') return { kind: 'stored' };
    if (operation === 'read' && result.kind === 'key' && typeof result.text === 'string')
      return { kind: 'key', text: keyTextOrRefuse(this, result.text) };
    const reason = ['locked', 'duplicate-items', 'already-exists', 'no-default-collection', 'prompt-required'].includes(
      String(result.reason),
    )
      ? String(result.reason)
      : 'the service refused or answered malformed data';
    throw keychainDidNotAnswer(this, reason);
  }
}
