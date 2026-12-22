import { expect, test } from 'bun:test';
import { ExportAccountsRequestSchema } from '../../../contract/routes/export.ts';
import { AccountDirectory, LoginStoreLock } from '../../../daemon/lib/accounts.ts';
import { AccountExport } from '../../../daemon/lib/account-export.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments, plantSeed, SEED } from './support.ts';

async function world() {
  const index = new MemoryLoginIndex(),
    sealed = new MemorySecretDocuments(),
    lock = new LoginStoreLock();
  const opened: string[][] = [];
  class Cipher extends FakeSecretCipher {
    override async openAll(entries: Parameters<FakeSecretCipher['openAll']>[0]) {
      opened.push(Object.keys(entries));
      return await super.openAll(entries);
    }
  }
  const cipher = new Cipher();
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK, { lock });
  await directory.putAccount('WORK', {
    label: 'Work, "quoted"',
    username: 'owner@example.test',
    password: 'private-password-123',
    extras: [
      { label: 'key', value: 'private-extra-123', sealed: true },
      { label: 'team', value: 'public', sealed: false },
    ],
    note: { text: 'first line\nsecond line', private: true },
    recoveryCodes: ['recovery-code-1', 'recovery-code-2'],
  });
  await directory.addSignIn('WORK', { place: { kind: 'site', domains: ['example.test'], match: ['example.test'] } });
  await plantSeed(directory, 'WORK', SEED, 'first', { algorithm: 'SHA256', digits: 8, period: 60 });
  await plantSeed(directory, 'WORK', 'GEZDGNBVGY3TQOJQ', 'second');
  await directory.putAccount('OTHER', { label: 'Other', password: 'other-private-value' });
  await directory.putAccount('PLAIN', {
    label: 'Plain',
    kind: 'secure-note',
    note: { text: 'plain note', private: false },
  });
  const holder = new AccountExport(index, sealed, cipher, lock);
  return { index, sealed, cipher, lock, directory, holder, opened };
}

// Independent CSV reader: quoted commas, doubled quotes and embedded line breaks are round-tripped as data.
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let cells: string[] = [],
    cell = '',
    quoted = false;
  for (let at = 0; at < text.length; at++) {
    const c = text[at];
    if (c === '"') {
      if (quoted && text[at + 1] === '"') {
        cell += '"';
        at++;
      } else quoted = !quoted;
    } else if (!quoted && c === ',') {
      cells.push(cell);
      cell = '';
    } else if (!quoted && c === '\n') {
      cells.push(cell);
      rows.push(cells);
      cells = [];
      cell = '';
    } else if (quoted || c !== '\r') cell += c;
  }
  return rows;
}

const selection = (ids: string[], seeds = false, recoveryCodes = false) =>
  ExportAccountsRequestSchema.parse({ accounts: ids, seeds, recoveryCodes });

test('only picked accounts are exported, quoted for Bitwarden; seeds and recovery codes are excluded before opening', async () => {
  const { holder, opened, index } = await world();
  const csv = await holder.export(selection(['WORK']));
  const rows = csvRows(csv);
  expect(rows[0]?.join(',')).toBe(
    'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
  );
  expect(rows).toHaveLength(2);
  expect(rows[1]?.[3]).toBe('Work, "quoted"');
  expect(rows[1]?.[4]).toBe('first line\nsecond line');
  expect(rows[1]?.[5]).toContain('Ferretry kind: login');
  expect(rows[1]?.[5]).toContain('key: private-extra-123');
  expect(rows[1]?.[7]).toBe('https://example.test');
  expect(rows[1]?.[8]).toBe('owner@example.test');
  expect(rows[1]?.[9]).toBe('private-password-123');
  expect(rows[1]?.[10]).toBe('');
  expect(csv).not.toContain(SEED);
  expect(csv).not.toContain('recovery-code');
  expect(csv).not.toContain('other-private-value');
  const allowed = index.accounts.accounts.WORK!;
  expect(opened.at(-1)?.toSorted()).toEqual(
    [allowed.seals.password, allowed.note?.seal, allowed.extras?.[0]?.seal]
      .filter((seal): seal is string => seal !== undefined)
      .toSorted(),
  );
});

test('seed and recovery ticks are independent, including parameters and further keys', async () => {
  const { holder, index } = await world();
  const withSeeds = csvRows(await holder.export(selection(['WORK'], true)))[1]!;
  const uri = new URL(withSeeds[10]!);
  expect(uri.searchParams.get('secret')).toBe(SEED);
  expect(uri.searchParams.get('algorithm')).toBe('SHA256');
  expect(uri.searchParams.get('digits')).toBe('8');
  expect(uri.searchParams.get('period')).toBe('60');
  expect(withSeeds[5]).toContain('TOTP second: otpauth://');
  expect(withSeeds[4]).not.toContain('recovery-code');
  const record = index.accounts.accounts.WORK!;
  await index.write({
    ...index.accounts,
    accounts: {
      ...index.accounts.accounts,
      WORK: {
        ...record,
        recoveryCodes: record.recoveryCodes?.map((code, i) => (i === 0 ? { ...code, usedAt: 'now' } : code)),
      },
    },
  });
  const withCodes = csvRows(await holder.export(selection(['WORK'], false, true)))[1]!;
  expect(withCodes[10]).toBe('');
  expect(withCodes[4]).toContain('recovery-code-1 (used)\nrecovery-code-2');
  const both = await holder.export(selection(['WORK'], true, true));
  expect(both).toContain(SEED);
  expect(both).toContain('recovery-code-1');
});

test('plain notes export without opening a sealed document; original kind is retained as a custom field', async () => {
  const { index, cipher, lock } = await world();
  const noRead = {
    read: async () => {
      throw new Error('must not open');
    },
    write: async () => {
      throw new Error('must not write');
    },
  };
  const csv = await new AccountExport(index, noRead, cipher, lock).export(selection(['PLAIN']));
  const cells = csvRows(csv)[1]!;
  expect(cells[2]).toBe('note');
  expect(cells[4]).toBe('plain note');
  expect(cells[5]).toContain('Ferretry kind: secure-note');
});

test('export writes neither index nor sealed store and never asks its cipher to seal a value', async () => {
  const { index, sealed, cipher, lock } = await world();
  let writes = 0;
  const refuse = async () => {
    writes++;
    throw new Error('no disk write allowed');
  };
  const holder = new AccountExport(
    { read: () => index.read(), write: refuse },
    { read: () => sealed.read(), write: refuse },
    { ...cipher, algorithm: cipher.algorithm, openAll: entries => cipher.openAll(entries), seal: refuse },
    lock,
  );
  expect(await holder.export(selection(['WORK'], true, true))).toContain('private-password-123');
  expect(writes).toBe(0);
});

test('a missing account or selected sealed field refuses the whole export', async () => {
  const { holder, index, sealed, cipher, lock } = await world();
  await expect(holder.export(selection(['WORK', 'MISSING']))).rejects.toThrow('no longer exists');
  const held = (await sealed.read())!;
  await sealed.write({ ...held, cipher: 'unknown' });
  await expect(holder.export(selection(['WORK']))).rejects.toThrow('Nothing was exported');
  await sealed.write({ ...held, entries: {} });
  await expect(holder.export(selection(['WORK']))).rejects.toThrow('could not be opened');
  await sealed.write(held);
  await expect(
    new AccountExport(index, new MemorySecretDocuments(), cipher, lock).export(selection(['WORK'])),
  ).rejects.toThrow('Nothing was exported');
  await expect(
    new AccountExport(
      index,
      sealed,
      { ...cipher, algorithm: cipher.algorithm, seal: cipher.seal, openAll: async () => new Map() },
      lock,
    ).export(selection(['WORK'])),
  ).rejects.toThrow('could not be opened');
  await expect(
    new AccountExport(new MemoryLoginIndex(), sealed, cipher, lock).export(selection(['WORK'])),
  ).rejects.toThrow('no longer exists');
});

test('selection is canonical, requires accounts and rejects duplicate or unknown input fields', () => {
  expect(selection(['WORK', 'OTHER']).accounts).toEqual(['OTHER', 'WORK']);
  expect(selection(['WORK'])).toEqual({ accounts: ['WORK'], seeds: false, recoveryCodes: false });
  for (const body of [{ accounts: [] }, { accounts: ['WORK', 'WORK'] }, { accounts: ['WORK'], seed: true }])
    expect(ExportAccountsRequestSchema.safeParse(body).success).toBe(false);
});

test('a note with an included TOTP seed uses a login row so importers retain that seed', async () => {
  const { holder, directory } = await world();
  await directory.putAccount('NOTE_SEED', {
    label: 'Note with a key',
    kind: 'secure-note',
    note: { text: 'private note', private: true },
  });
  await plantSeed(directory, 'NOTE_SEED', SEED);
  expect(csvRows(await holder.export(selection(['NOTE_SEED'], false)))[1]?.[2]).toBe('note');
  const included = csvRows(await holder.export(selection(['NOTE_SEED'], true)))[1];
  expect(included?.[2]).toBe('login');
  expect(included?.[10]).toContain(SEED);
});
