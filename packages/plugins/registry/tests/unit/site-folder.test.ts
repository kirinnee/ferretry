import { describe, expect, test } from 'bun:test';
import {
  planSiteWrite,
  SITE_LEDGER_FILE,
  siteLedgerText,
  type SiteFile,
  type SiteFolderEntry,
} from '../../contract/index.ts';

const files: SiteFile[] = [
  { path: 'v0.1/servers', text: '{"servers":[]}\n' },
  { path: 'ferretry-registry.json', text: '{}\n' },
];
const made = async (): Promise<SiteFile[]> => [...files, { path: SITE_LEDGER_FILE, text: await siteLedgerText(files) }];

const folder = (disk: Record<string, string>, extra: SiteFolderEntry[] = []) => ({
  entries: [
    ...Object.keys(disk).map(path => ({ path, kind: 'file' as const })),
    ...(Object.keys(disk).some(path => path.startsWith('v0.1/')) ? [{ path: 'v0.1', kind: 'dir' as const }] : []),
    ...extra,
  ],
  textOf: async (path: string) => disk[path],
});

describe('when a made site may be written into a folder', () => {
  test('the ledger lists names and hashes of the other files only', async () => {
    const ledger = JSON.parse(await siteLedgerText(await made())) as { files: { path: string; sha256: string }[] };
    expect(ledger.files.map(f => f.path)).toEqual(['v0.1/servers', 'ferretry-registry.json']);
    expect(ledger.files.every(f => /^[0-9a-f]{64}$/u.test(f.sha256))).toBe(true);
    expect(Object.keys(ledger)).toEqual(['format', 'version', 'files']);
  });
  test('an empty folder, or one that holds only a git repository, is written', async () => {
    expect(await planSiteWrite(folder({}), await made())).toMatchObject({ ok: true });
    expect(await planSiteWrite(folder({}, [{ path: '.git', kind: 'dir' }]), await made())).toMatchObject({ ok: true });
  });
  test('a folder this feature wrote, still as written, is written again', async () => {
    const disk = Object.fromEntries((await made()).map(f => [f.path, f.text]));
    expect(await planSiteWrite(folder(disk), await made())).toMatchObject({ ok: true });
  });
  test('a file changed after it was written is refused by name, and so is one that cannot be read', async () => {
    const disk = Object.fromEntries((await made()).map(f => [f.path, f.text]));
    const changed = await planSiteWrite(folder({ ...disk, 'ferretry-registry.json': '{"edited":true}' }), await made());
    expect(changed).toEqual({
      ok: false,
      sentence: expect.stringMatching(/changed after they were written/u),
      names: ['ferretry-registry.json'],
    });
    const unreadable = {
      ...folder(disk),
      textOf: async (path: string) => (path === 'v0.1/servers' ? undefined : disk[path]),
    };
    expect(await planSiteWrite(unreadable, await made())).toMatchObject({ ok: false, names: ['v0.1/servers'] });
  });
  test('a ledgered file that was deleted is not an error: it is written again', async () => {
    const disk = Object.fromEntries((await made()).map(f => [f.path, f.text]));
    delete disk['ferretry-registry.json'];
    expect(await planSiteWrite(folder(disk), await made())).toMatchObject({ ok: true });
  });
  test('a folder that was not made by this feature is refused, with the names that stand in the way', async () => {
    const plan = await planSiteWrite(folder({ 'notes.txt': 'mine', 'v0.1/servers': 'someone else' }), await made());
    expect(plan).toMatchObject({ ok: false, sentence: expect.stringMatching(/not empty/u) });
    expect(plan.ok ? [] : plan.names).toContain('notes.txt');
  });
  test('a made folder with a file of the person’s own beside it is refused by name; nothing is overwritten', async () => {
    const disk = Object.fromEntries((await made()).map(f => [f.path, f.text]));
    const plan = await planSiteWrite(folder({ ...disk, LICENSE: 'mit' }), await made());
    expect(plan).toEqual({ ok: false, sentence: expect.stringMatching(/did not write/u), names: ['LICENSE'] });
  });
  test('a link anywhere is refused and never followed', async () => {
    expect(await planSiteWrite(folder({}, [{ path: 'servers', kind: 'link' }]), await made())).toMatchObject({
      ok: false,
      names: ['servers'],
    });
  });
  test('a damaged ledger is refused: nothing can be told from the person’s own files', async () => {
    for (const text of ['not json', '{"format":"other"}'])
      expect(await planSiteWrite(folder({ [SITE_LEDGER_FILE]: text }), await made())).toMatchObject({
        ok: false,
        names: [SITE_LEDGER_FILE],
      });
    const unreadable = { entries: [{ path: SITE_LEDGER_FILE, kind: 'file' as const }], textOf: async () => undefined };
    expect(await planSiteWrite(unreadable, await made())).toMatchObject({
      ok: false,
      sentence: expect.stringMatching(/not empty/u),
    });
  });
  test('only eight names are said', async () => {
    const disk = Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`f${String(at)}`, 'x']));
    const plan = await planSiteWrite(folder(disk), await made());
    expect(plan.ok ? [] : plan.names).toHaveLength(8);
  });
});
