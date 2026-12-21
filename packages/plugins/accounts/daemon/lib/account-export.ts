import { ApiError } from '@ferretry/kernel/contract';
import type { ExportAccountsSelection } from '../../contract/routes/export.ts';
import { placeHosts, type AccountRecord } from '../../contract/routes/index.ts';
import type { LoginIndexStore, LoginStoreLock } from './accounts.ts';
import type { SecretCipherPort, SecretDocumentStore } from './seal.ts';

/** Bitwarden's documented individual-vault header: https://bitwarden.com/help/condition-bitwarden-import/ */
export const BITWARDEN_CSV_COLUMNS =
  'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp';
const row = (cells: readonly string[]) => cells.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',');

/** Separate export holder. Its only method returns CSV directly to the owner route; it has no file-write port. */
export class AccountExport {
  constructor(
    private readonly index: LoginIndexStore,
    private readonly sealed: SecretDocumentStore,
    private readonly cipher: SecretCipherPort,
    private readonly lock: LoginStoreLock,
  ) {}

  async export(selection: ExportAccountsSelection): Promise<string> {
    return await this.lock.run(async () => {
      const index = await this.index.read();
      const accounts = selection.accounts.map(id => {
        const account = index?.accounts[id];
        if (account === undefined || !Object.hasOwn(index?.accounts ?? {}, id))
          throw new ApiError(
            404,
            'A selected account no longer exists. Pick the accounts again.',
            'export_account_gone',
          );
        return account;
      });
      const names = accounts
        .flatMap(account => [
          account.seals.password,
          account.note?.seal,
          ...(account.extras ?? []).map(field => field.seal),
          ...(selection.seeds ? (account.factors ?? []).flatMap(key => (key.kind === 'totp' ? [key.seal] : [])) : []),
          ...(selection.recoveryCodes ? (account.recoveryCodes ?? []).map(code => code.seal) : []),
        ])
        .filter((name): name is string => name !== undefined);
      const document = names.length === 0 ? undefined : await this.sealed.read();
      if (names.length > 0 && (document === undefined || document.cipher !== this.cipher.algorithm))
        throw new ApiError(
          503,
          'The account store could not be opened. Nothing was exported.',
          'export_store_unavailable',
        );
      const entries = Object.fromEntries(
        names.map(name => {
          const entry = document?.entries[name];
          if (entry === undefined)
            throw new ApiError(503, 'A selected field could not be opened.', 'export_store_unavailable');
          return [name, entry];
        }),
      );
      const opened = names.length === 0 ? new Map<string, string>() : await this.cipher.openAll(entries);
      const value = (name: string | undefined): string => {
        if (name === undefined) return '';
        const held = opened.get(name);
        if (held === undefined)
          throw new ApiError(503, 'A selected field could not be opened.', 'export_store_unavailable');
        return held;
      };
      const lines = accounts.map((account, accountIndex) => {
        const seeds = selection.seeds
          ? (account.factors ?? []).flatMap(key => {
              if (key.kind !== 'totp' || key.seal === undefined || key.params === undefined) return [];
              const uri = new URL(`otpauth://totp/${encodeURIComponent(account.label)}`);
              uri.searchParams.set('secret', value(key.seal));
              uri.searchParams.set('algorithm', key.params.algorithm);
              uri.searchParams.set('digits', String(key.params.digits));
              uri.searchParams.set('period', String(key.params.period));
              return [{ label: key.label, uri: uri.toString() }];
            })
          : [];
        const fields = [
          `Ferretry account: ${selection.accounts[accountIndex]}`,
          `Ferretry kind: ${account.kind ?? 'login'}`,
          ...(account.extras ?? []).map(field => `${field.label}: ${field.value ?? value(field.seal)}`),
        ];
        for (const seed of seeds.slice(1)) fields.push(`TOTP ${seed.label}: ${seed.uri}`);
        const notes = [account.note?.text ?? value(account.note?.seal)];
        if (selection.recoveryCodes && (account.recoveryCodes?.length ?? 0) > 0)
          notes.push(
            `Recovery codes (used and unused):\n${account.recoveryCodes?.map(code => `${value(code.seal)}${code.usedAt === undefined ? '' : ' (used)'}`).join('\n')}`,
          );
        const uris = Object.values(index?.signIns ?? {})
          .filter(signIn => signIn.account === account.key)
          .flatMap(signIn =>
            signIn.place.kind === 'site' ? placeHosts(signIn.place).map(host => `https://${host}`) : [],
          );
        return row([
          '',
          account.favourite === true ? '1' : '0',
          this.kind(account, seeds.length > 0 || uris.length > 0),
          account.label,
          notes.filter(note => note !== '').join('\n\n'),
          fields.join('\n'),
          '0',
          [...new Set(uris)].join(','),
          account.username ?? '',
          value(account.seals.password),
          seeds[0]?.uri ?? '',
        ]);
      });
      return `${BITWARDEN_CSV_COLUMNS}\r\n${lines.join('\r\n')}\r\n`;
    });
  }

  private kind(account: AccountRecord, hasLoginParts: boolean): string {
    return (account.kind === 'secure-note' || account.kind === 'recovery-codes') &&
      account.seals.password === undefined &&
      account.username === undefined &&
      !hasLoginParts
      ? 'note'
      : 'login';
  }
}
