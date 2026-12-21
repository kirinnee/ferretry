import { ApiError } from '@ferretry/kernel/contract';
import { automaticKeysInOfferOrder, twoFactorKeySummaryOf, type AccountId } from '../../contract/routes/index.ts';
import type { SecretCipherPort, SecretDocumentStore } from './seal.ts';
import type { LoginIndexStore } from './accounts.ts';
import { totpCode } from './totp.ts';

/** The owner's reveal holder. One method, one field; no getter is added to AccountVault or its directory. */
export class AccountReveal {
  constructor(
    private readonly index: LoginIndexStore,
    private readonly sealed: SecretDocumentStore,
    private readonly cipher: SecretCipherPort,
    private readonly now: () => number,
    private readonly maskCode?: (code: string) => void,
  ) {}

  async reveal(id: AccountId, field: string): Promise<string> {
    const index = await this.index.read();
    const account = index?.accounts[id];
    if (account === undefined || !Object.hasOwn(index?.accounts ?? {}, id))
      throw new ApiError(404, 'That account no longer exists.', 'unknown_account');
    const extra = field.startsWith('extra:') ? account.extras?.find(each => each.id === field.slice(6)) : undefined;
    if (extra?.value !== undefined) return extra.value;
    if (field === 'note' && account.note?.text !== undefined) return account.note.text;
    const [first] = automaticKeysInOfferOrder((account.factors ?? []).map(twoFactorKeySummaryOf));
    const factor = account.factors?.find(each => each.id === first?.id);
    const names =
      field === 'recovery-codes'
        ? (account.recoveryCodes ?? []).map(each => each.seal)
        : [
            field === 'password'
              ? account.seals.password
              : field === 'note'
                ? account.note?.seal
                : field === 'totp-code-now' && factor?.kind === 'totp'
                  ? factor.seal
                  : extra?.seal,
          ].filter((name): name is string => name !== undefined);
    if (names.length === 0) throw new ApiError(404, 'That account has no saved value for this field.', 'no_such_field');
    const document = await this.sealed.read();
    if (document === undefined || document.cipher !== this.cipher.algorithm)
      throw new ApiError(503, 'The account store could not be opened.', 'account_store_unavailable');
    const picked = Object.fromEntries(
      names.map(name => {
        const entry = document.entries[name];
        if (entry === undefined)
          throw new ApiError(503, 'A saved field could not be opened.', 'account_store_unavailable');
        return [name, entry];
      }),
    );
    const values = await this.cipher.openAll(picked);
    const opened = names.map(name => {
      const value = values.get(name);
      if (value === undefined)
        throw new ApiError(503, 'A saved field could not be opened.', 'account_store_unavailable');
      return value;
    });
    const value = opened.join('\n');
    if (field !== 'totp-code-now') return value;
    const code =
      factor?.kind === 'totp' && factor.params !== undefined ? totpCode(value, factor.params, this.now()) : undefined;
    if (code === undefined) throw new ApiError(422, 'This 2FA key cannot make a code.', 'invalid_totp');
    if (this.maskCode === undefined) throw new ApiError(503, 'Code masking is unavailable.', 'reveal_mask_unavailable');
    this.maskCode(code);
    return code;
  }
}
