/**
 * THE ACCOUNTS LIST, KEPT AND SEARCHED, AND THE KINDS ON ONE ACCOUNT (W3-1 part 2): a row shows its kind, star, tags and
 * recovery-code count; archived accounts leave the default list and come back under Archived; search narrows by names,
 * tags and hosts and never matches or shows a value; every kind draws its own parts with a sealed value only as dots; and
 * replacing recovery codes is said plainly and takes a second press, apart from adding.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import {
  codesFromText,
  extrasWrite,
  kindLine,
  recoveryWords,
  listCounts,
  replaceCodesWarning,
  visibleList,
  withTag,
} from '../../../app/lib/account-organise.ts';
import { type AccountList, AccountListSchema } from '../../../contract/routes/index.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { type Call, fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const AT = '2026-10-31T10:00:00.000Z';
const SECRET = 'sk-live-never-on-screen-77';
const SI = 'si_0000000000000001';

const account = (id: string, label: string, over: object = {}) => ({
  id,
  label,
  kind: 'login',
  fields: { password: true },
  factors: [],
  signIns: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

const LIST: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    account('GITHUB', 'GitHub', { username: 'kirin', tags: ['dev', 'work'], favourite: true, signIns: [SI] }),
    account('OPENAI', 'OpenAI', {
      kind: 'api-key',
      tags: ['ai'],
      extras: [
        { id: 'xf_00000001', label: 'Org', sealed: false, text: 'acme-org' },
        { id: 'xf_00000002', label: 'Token', sealed: true },
      ],
    }),
    account('BACKUP', 'Backup codes', {
      kind: 'recovery-codes',
      fields: { password: false },
      recoveryCodes: { total: 10, left: 8 },
    }),
    account('MEMO', 'Safe note', { kind: 'secure-note', fields: { password: false }, note: { sealed: true } }),
    account('OLD', 'Old VPN', { archived: true, tags: ['work'] }),
  ],
  signIns: [
    {
      id: SI,
      account: 'GITHUB',
      place: { kind: 'site', domains: ['github.com'], match: [] },
      method: { kind: 'password' },
      createdAt: AT,
      updatedAt: AT,
    },
  ],
});

const screen = async (open?: string) => {
  const fake = fakeClient((call: Call) => {
    if (call.route === 'GET /v1/accounts') return LIST;
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (call.route === 'GET /v1/accounts/switches') return { switches: {} };
    if (call.route.startsWith('PUT /v1/accounts/:id') || call.route.includes('archive'))
      return LIST.accounts.find(each => each.id === (open ?? 'GITHUB'));
    throw new Error(`the fake daemon has no answer for ${call.route}`);
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  const all = (selector: string) => [...view.container.querySelectorAll<HTMLElement>(selector)];
  // An archived account is on the list only under Archived.
  if (open === 'OLD') await click(q('[data-context-chip="archived"]'));
  if (open !== undefined) await click(q(`[data-accounts-row="${open}"] button`));
  const rowIds = () => all('[data-accounts-row]').map(row => row.getAttribute('data-accounts-row'));
  return { q, all, view, calls: fake.calls, rowIds };
};

describe('the list, as pure decisions', () => {
  it('should hide archived accounts from the default view and show only them under Archived', () => {
    const ids = (filter: Parameters<typeof visibleList>[1]) => visibleList(LIST, filter).accounts.map(each => each.id);
    expect(ids({ view: 'all', query: '' })).toEqual(['GITHUB', 'OPENAI', 'BACKUP', 'MEMO']);
    expect(ids({ view: 'archived', query: '' })).toEqual(['OLD']);
    expect(ids({ view: 'favourites', query: '' })).toEqual(['GITHUB']);
    expect(ids({ view: 'all', tag: 'work', query: '' })).toEqual(['GITHUB']);
    expect(ids({ view: 'archived', tag: 'work', query: '' })).toEqual(['OLD']);
    expect(ids({ view: 'all', query: 'github.com' })).toEqual(['GITHUB']);
    expect(visibleList(LIST, { view: 'all', query: 'github' }).signIns).toHaveLength(1);
    expect(visibleList(LIST, { view: 'all', query: 'openai' }).signIns).toHaveLength(0);
  });

  it('should count each view and list the tags of accounts that are not archived', () => {
    const counts = listCounts(LIST);
    expect([counts.all, counts.favourites, counts.archived]).toEqual([4, 1, 1]);
    expect(counts.tags).toEqual([
      { tag: 'ai', count: 1 },
      { tag: 'dev', count: 1 },
      { tag: 'work', count: 1 },
    ]);
  });

  it('should add a tag once in one spelling, read codes one per line, and write extras with a value only for the new one', () => {
    expect(withTag(['dev'], '  Dev ')).toEqual(['dev']);
    expect(withTag(['dev'], ' New  Tag ')).toEqual(['dev', 'new tag']);
    expect(withTag(undefined, '  ')).toEqual([]);
    expect(codesFromText(' aaaa-1111 \r\n\n bbbb-2222\n')).toEqual(['aaaa-1111', 'bbbb-2222']);
    const extras = LIST.accounts[1]?.extras;
    expect(extrasWrite(extras, { remove: 'xf_00000001' })).toEqual([
      { id: 'xf_00000002', label: 'Token', sealed: true },
    ]);
    expect(extrasWrite(extras, { add: { label: 'Region', value: 'eu', sealed: false } })).toEqual([
      { id: 'xf_00000001', label: 'Org', sealed: false },
      { id: 'xf_00000002', label: 'Token', sealed: true },
      { label: 'Region', value: 'eu', sealed: false },
    ]);
  });

  it('should say what replacing all the codes throws away, with the count', () => {
    const words = replaceCodesWarning({ recoveryCodes: { total: 10, left: 8 } });
    expect(words).toContain('replaces all 10 saved codes');
    expect(words).toContain('forgets which ones you already used');
    expect(words).toContain('add codes instead');
  });
});

describe('the list on screen', () => {
  it('should ask for archived accounts too, draw kind, star, tags and the code count, and hide archived ones by default', async () => {
    const s = await screen();
    expect(s.calls.find(call => call.route === 'GET /v1/accounts')?.path).toBe('/v1/accounts?archived=include');
    expect(s.rowIds().toSorted()).toEqual(['BACKUP', 'GITHUB', 'MEMO', 'OPENAI']);
    expect(s.q('[data-accounts-row="GITHUB"] [data-accounts-star]')).not.toBeNull();
    expect(s.q('[data-accounts-row="OPENAI"] [data-accounts-kind-icon="api-key"]')).not.toBeNull();
    expect(s.q('[data-accounts-row="GITHUB"] [data-accounts-row-tags]')?.textContent).toBe('devwork');
    expect(s.q('[data-accounts-row="BACKUP"]')?.textContent).toContain('8 of 10 codes left');
    expect(s.view.container.textContent).not.toContain(SECRET);
  });

  it('should show archived accounts only under Archived, favourites under Favourites and a tag under its chip', async () => {
    const s = await screen();
    await click(s.q('[data-context-chip="archived"]'));
    expect(s.rowIds()).toEqual(['OLD']);
    expect(s.q('[data-accounts-row="OLD"]')?.textContent).toContain('Archived');
    await click(s.q('[data-context-chip="favourites"]'));
    expect(s.rowIds()).toEqual(['GITHUB']);
    await click(s.q('[data-context-chip="all"]'));
    await click(s.q('[data-context-chip="ai"]'));
    expect(s.rowIds()).toEqual(['OPENAI']);
  });

  it('should narrow by search over names, tags and hosts, and match nothing for a value or a username', async () => {
    const s = await screen();
    const search = () => s.q('[data-accounts-search]');
    await typeInto(search(), 'github.com');
    expect(s.rowIds()).toEqual(['GITHUB']);
    await typeInto(search(), 'openai ai');
    expect(s.rowIds()).toEqual(['OPENAI']);
    await typeInto(search(), SECRET);
    expect(s.rowIds()).toEqual([]);
    expect(s.q('[data-accounts-none-match]')?.textContent).toContain('No account matches');
    await typeInto(search(), 'kirin');
    expect(s.rowIds()).toEqual([]);
    expect(s.view.container.innerHTML).not.toContain(SECRET);
  });
});

describe('each kind on its own page, sealed values as dots only', () => {
  it('should draw an API key as hidden, with its plain and sealed extra fields', async () => {
    const s = await screen('OPENAI');
    expect(s.q('[data-accounts-kind-panel="api-key"]')).not.toBeNull();
    expect(s.q('[data-accounts-extra="xf_00000001"]')?.textContent).toContain('acme-org');
    const hidden = s.q('[data-accounts-extra="xf_00000002"] [data-accounts-hidden]');
    expect(hidden?.textContent).toBe('••••••••');
    expect(hidden?.getAttribute('aria-label')).toBe('hidden');
    expect(s.q('[data-accounts-panel="details"]')).not.toBeNull();
  });

  it('should draw recovery codes as a count with the codes hidden, and a private note as hidden', async () => {
    const codes = await screen('BACKUP');
    expect(codes.q('[data-accounts-codes-panel]')?.textContent).toContain('8 of 10 codes left');
    expect(codes.q('[data-accounts-codes-panel] [data-accounts-hidden]')).not.toBeNull();
    const note = await screen('MEMO');
    expect(note.q('[data-accounts-note-panel]')?.textContent).toContain('private');
    expect(note.q('[data-accounts-note-panel] [data-accounts-hidden]')).not.toBeNull();
  });

  it('should send a new sealed extra field once, empty the box, and never put the value in the markup', async () => {
    const s = await screen('OPENAI');
    await typeInto(s.q('[data-accounts-extra-label]'), 'Backup key');
    await typeInto(s.q('[data-accounts-extra-value]'), SECRET);
    expect(s.view.container.innerHTML).not.toContain(SECRET);
    await click(s.q('[data-accounts-extra-add]'));
    await settle();
    const put = s.calls.filter(call => call.route === 'PUT /v1/accounts/:id');
    expect(put).toHaveLength(1);
    expect(put[0]?.body).toEqual({
      extras: [
        { id: 'xf_00000001', label: 'Org', sealed: false },
        { id: 'xf_00000002', label: 'Token', sealed: true },
        { label: 'Backup key', value: SECRET, sealed: true },
      ],
    });
    expect((s.q('[data-accounts-extra-value]') as HTMLInputElement).value).toBe('');
    expect(s.view.container.innerHTML).not.toContain(SECRET);
  });
});

describe('recovery codes: add keeps, replace says so first', () => {
  const type = async (s: Awaited<ReturnType<typeof screen>>, text: string) =>
    await typeInto(s.q('[data-accounts-codes-box]'), text, 'textarea');

  it('should add codes as an add, keeping what is saved, with one press', async () => {
    const s = await screen('BACKUP');
    expect((s.q('[data-accounts-codes-add]') as HTMLButtonElement).disabled).toBe(true);
    await type(s, 'new-aaaa-1\nnew-bbbb-2\n');
    expect(s.q('[data-accounts-codes-note]')?.textContent).toContain('keeps the saved ones');
    await click(s.q('[data-accounts-codes-add]'));
    await settle();
    const put = s.calls.filter(call => call.route === 'PUT /v1/accounts/:id');
    expect(put[0]?.body).toEqual({ addRecoveryCodes: ['new-aaaa-1', 'new-bbbb-2'] });
    expect((s.q('[data-accounts-codes-box]') as HTMLTextAreaElement).value).toBe('');
  });

  it('should say plainly that replace-all resets the crossed-off codes, and send nothing until it is confirmed', async () => {
    const s = await screen('BACKUP');
    await type(s, 'fresh-1111\nfresh-2222');
    expect(s.q('[data-accounts-replace-warning]')).toBeNull();
    await click(s.q('[data-accounts-codes-replace]'));
    const warning = s.q('[data-accounts-replace-warning]')?.textContent ?? '';
    expect(warning).toContain('replaces all 10 saved codes');
    expect(warning).toContain('forgets which ones you already used');
    expect(s.calls.filter(call => call.route === 'PUT /v1/accounts/:id')).toHaveLength(0);
    await click(s.q('[data-accounts-codes-replace-confirm]'));
    await settle();
    const put = s.calls.filter(call => call.route === 'PUT /v1/accounts/:id');
    expect(put).toHaveLength(1);
    expect(put[0]?.body).toEqual({ recoveryCodes: ['fresh-1111', 'fresh-2222'] });
  });

  it('should let the person back out of replace-all, keeping what is saved', async () => {
    const s = await screen('BACKUP');
    await type(s, 'fresh-1111');
    await click(s.q('[data-accounts-codes-replace]'));
    await click(s.all('button').find(button => button.textContent?.includes('Keep what is saved')) ?? null);
    expect(s.q('[data-accounts-replace-warning]')).toBeNull();
    expect(s.calls.filter(call => call.route === 'PUT /v1/accounts/:id')).toHaveLength(0);
  });
});

describe('favourite, tags and archive on an account', () => {
  it('should send a favourite, a new tag and a removed tag as plain writes', async () => {
    const s = await screen('GITHUB');
    const puts = () => s.calls.filter(call => call.route === 'PUT /v1/accounts/:id').map(call => call.body);
    await click(s.q('[data-accounts-favourite]'));
    await typeInto(s.q('[data-accounts-tag-input]'), '  Ops ');
    await click(s.q('[data-accounts-tag-add]'));
    await click(s.q('[data-accounts-tag="dev"] button'));
    expect(puts()).toEqual([{ favourite: false }, { tags: ['dev', 'work', 'ops'] }, { tags: ['work'] }]);
  });

  it('should archive through its own route, say what it does, and hide the ferret switch on an archived account', async () => {
    const s = await screen('GITHUB');
    expect(s.q('[data-accounts-archive]')?.textContent).toContain('comes back to Ask first, never Use automatically');
    expect(s.q('[data-accounts-switch]')).not.toBeNull();
    await click(s.q('[data-accounts-archive-toggle]'));
    await settle();
    expect(
      s.calls.some(
        call => call.route === 'POST /v1/accounts/:id/archive' && call.path === '/v1/accounts/GITHUB/archive',
      ),
    ).toBe(true);
    const archived = await screen('OLD');
    expect(archived.q('[data-accounts-archived-note]')?.textContent).toContain('ferrets cannot see or use');
    expect(archived.q('[data-accounts-switch]')).toBeNull();
    expect(archived.q('[data-accounts-archive-toggle]')?.textContent).toContain('Unarchive');
    await click(archived.q('[data-accounts-archive-toggle]'));
    await settle();
    expect(archived.calls.some(call => call.route === 'POST /v1/accounts/:id/unarchive')).toBe(true);
  });
});

describe('the words a row carries for its kind', () => {
  const summary = (over: object) =>
    AccountListSchema.parse({ v: 1, health: 'ready', accounts: [account('A1', 'One', over)], signIns: [] })
      .accounts[0]!;

  it('says when no recovery codes are left, apart from how many remain', () => {
    expect(recoveryWords(summary({ kind: 'recovery-codes', recoveryCodes: { left: 0, total: 10 } }))).toBe(
      'no recovery codes left of 10',
    );
    expect(recoveryWords(summary({ kind: 'recovery-codes', recoveryCodes: { left: 8, total: 10 } }))).toBe(
      '8 of 10 codes left',
    );
  });

  it('says whether an API key holds its key, and nothing else', () => {
    expect(kindLine(summary({ kind: 'api-key', fields: { password: true } }))).toEqual(['key saved']);
    expect(kindLine(summary({ kind: 'api-key', fields: { password: false } }))).toEqual(['no key saved']);
  });

  it('says an SSH key by whether it holds a key and how many servers it has', () => {
    const ssh = (servers: number) => ({
      publicKey: 'ssh-ed25519 AAAA',
      fingerprint: `SHA256:${'A'.repeat(43)}`,
      servers: Array.from({ length: servers }, (_, at) => ({
        id: `ss_0000000${String(at)}`,
        user: 'u',
        host: `h${String(at)}.example`,
        target: `u@h${String(at)}.example`,
        pinned: [],
      })),
    });
    expect(kindLine(summary({ kind: 'ssh-key', fields: { password: false } }))).toEqual(['no key yet', 'no servers']);
    expect(kindLine(summary({ kind: 'ssh-key', fields: { password: false }, ssh: ssh(1) }))).toEqual([
      'key held by this machine',
      '1 server',
    ]);
    expect(kindLine(summary({ kind: 'ssh-key', fields: { password: false }, ssh: ssh(2) }))[1]).toBe('2 servers');
  });

  it('says an authenticator by its keys, and recovery codes by how many are left or that none are saved', () => {
    expect(kindLine(summary({ kind: 'authenticator', fields: { password: false } }))).toHaveLength(1);
    expect(
      kindLine(summary({ kind: 'recovery-codes', fields: { password: false }, recoveryCodes: { left: 3, total: 10 } })),
    ).toEqual(['3 of 10 codes left']);
    expect(kindLine(summary({ kind: 'recovery-codes', fields: { password: false } }))).toEqual(['no codes saved']);
  });
});
