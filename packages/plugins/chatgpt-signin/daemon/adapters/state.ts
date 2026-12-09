import type { StatePort } from '@ferretry/kernel/contract';
import { type AccountsFile, CHATGPT_ACCOUNTS, EMPTY_ACCOUNTS } from '../../contract/index.ts';
import type { AccountStore } from '../lib/ports.ts';

/**
 * `state/chatgpt-signin/accounts.json` through the kernel's state port (atomic, format-checked): the facts about each
 * registration that are NOT secret. DAMAGED IS NOT EMPTY: a document that will not read raises, rather than reading as
 * "never signed in" and quietly orphaning tokens the Vault and the sealed document still hold. Updates are serialized.
 */
export class StateAccounts implements AccountStore {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly state: StatePort) {}

  async read(): Promise<AccountsFile> {
    const read = await this.state.read(CHATGPT_ACCOUNTS);
    if (!read.ok) throw new Error('accounts.json is not a document this daemon can read');
    return read.value ?? EMPTY_ACCOUNTS;
  }

  update(fn: (current: AccountsFile) => AccountsFile): Promise<AccountsFile> {
    const run = this.tail.then(async () => {
      const next = fn(await this.read());
      await this.state.write(CHATGPT_ACCOUNTS, next);
      return next;
    });
    this.tail = run.catch(() => undefined);
    return run;
  }
}
