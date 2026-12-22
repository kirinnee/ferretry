/**
 * `vault.copy-accounts`: the rows the panel lists, and the narrowing that says a provided value has the hook's shape. A value
 * that does not is no provider; rows that do not parse are not drawn.
 */
import { describe, expect, it } from 'bun:test';
import {
  COPY_ACCOUNT_BLOCKS,
  COPY_ACCOUNT_TITLE_MAX,
  CopyAccountRowsSchema,
  isVaultCopyAccounts,
  parseCopyAccountRows,
  VAULT_APP_HOOKS,
  VAULT_COPY_ACCOUNTS_HOOK,
} from '../../../contract/index.ts';

describe('the hook’s name and narrowing', () => {
  it('is declared once, under the name both halves use', () => {
    expect(VAULT_COPY_ACCOUNTS_HOOK).toBe('vault.copy-accounts');
    expect(Object.keys(VAULT_APP_HOOKS)).toEqual(['vault.copy-accounts']);
    expect(VAULT_APP_HOOKS[VAULT_COPY_ACCOUNTS_HOOK]).toBe(isVaultCopyAccounts);
  });

  it('takes a value with a list and nothing else', () => {
    expect(isVaultCopyAccounts({ list: async () => [] })).toBe(true);
    for (const value of [undefined, null, 'x', 3, {}, { list: 'no' }, { rows: [] }])
      expect(isVaultCopyAccounts(value)).toBe(false);
  });
});

describe('the rows', () => {
  it('accepts a copyable account named by its handle, with or without a seed', () => {
    const rows = CopyAccountRowsSchema.parse([
      { id: 'GITHUB', title: 'GitHub · kirin', seed: true },
      { id: 'GOOGLE_2', title: 'Google', seed: false },
    ]);
    expect(rows.map(row => row.id)).toEqual(['GITHUB', 'GOOGLE_2']);
  });

  it('accepts the two kinds that are listed and never copied, under their own ids', () => {
    expect([...COPY_ACCOUNT_BLOCKS]).toEqual(['ssh-key', 'git-account']);
    expect(
      CopyAccountRowsSchema.safeParse([
        { id: 'DEPLOY', title: 'Deploy key', seed: false, blocked: 'ssh-key' },
        { id: 'github-octo', title: 'GitHub · octo', seed: false, blocked: 'git-account' },
      ]).success,
    ).toBe(true);
  });

  it('refuses a copyable row that is not a handle, so a Git account can never be named', () => {
    expect(CopyAccountRowsSchema.safeParse([{ id: 'github-octo', title: 'GitHub · octo', seed: false }]).success).toBe(
      false,
    );
  });

  it('refuses a row with a field it does not know, a value, a missing title, or a duplicate', () => {
    const base = { id: 'GITHUB', title: 'GitHub', seed: false };
    expect(CopyAccountRowsSchema.safeParse([{ ...base, password: 'x' }]).success).toBe(false);
    expect(CopyAccountRowsSchema.safeParse([{ id: 'GITHUB', seed: false }]).success).toBe(false);
    expect(CopyAccountRowsSchema.safeParse([{ ...base, blocked: 'other' }]).success).toBe(false);
    expect(CopyAccountRowsSchema.safeParse([base, base]).success).toBe(false);
    expect(CopyAccountRowsSchema.safeParse('rows').success).toBe(false);
  });
});

describe('a title that is too long is shortened, never the reason the whole list is refused', () => {
  const ok = { id: 'GITHUB', title: 'GitHub', seed: false };

  it('cuts a 339-character title to 200 with an ellipsis and keeps every row', () => {
    const parsed = parseCopyAccountRows([ok, { id: 'LONG', title: 'x'.repeat(339), seed: true }]);
    expect(parsed.success).toBe(true);
    const rows = parsed.success ? parsed.data : [];
    expect(rows.map(row => row.id)).toEqual(['GITHUB', 'LONG']);
    expect(rows[1]?.title).toHaveLength(COPY_ACCOUNT_TITLE_MAX);
    expect(rows[1]?.title.endsWith('…')).toBe(true);
    expect(rows[1]?.seed).toBe(true);
  });

  it('leaves a title at the limit alone, and still refuses anything else wrong', () => {
    const exact = 'y'.repeat(COPY_ACCOUNT_TITLE_MAX);
    const parsed = parseCopyAccountRows([{ ...ok, title: exact }]);
    expect(parsed.success && parsed.data[0]?.title).toBe(exact);
    expect(parseCopyAccountRows([{ id: 'X', title: 1, seed: false }]).success).toBe(false);
    expect(parseCopyAccountRows([null]).success).toBe(false);
    expect(parseCopyAccountRows('rows').success).toBe(false);
  });
});
