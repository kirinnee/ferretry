import { describe, expect, test } from 'bun:test';
import type { SiteFolderEntry } from '../../../../contract/site-folder.ts';
import { siteLedgerText } from '../../../../contract/site-folder.ts';
import type { MakeSitePreview, SiteFile } from '../../../../contract/wire/registry-site.ts';
import { SiteController } from '../../../../cli/lib/site/controller.ts';
import { ClientSiteGateway } from '../../../../cli/lib/site/gateway.ts';
import { REGISTRY_ID, registry, registryList } from '../registry/fixtures.ts';

const files: SiteFile[] = [
  { path: 'v0.1/servers', text: '{"servers":[]}\n' },
  { path: 'ferretry-registry.json', text: '{}\n' },
];
const withLedger = async (): Promise<SiteFile[]> => [
  ...files,
  { path: '.ferretry-site.json', text: await siteLedgerText(files) },
];

async function world(
  options: {
    disk?: Record<string, string>;
    extra?: SiteFolderEntry[];
    interactive?: boolean;
    answer?: string;
    leftOut?: MakeSitePreview['leftOut'];
    skills?: number;
    missing?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const out: string[] = [];
  const diagnostics: string[] = [];
  const written = new Map<string, string>();
  const ensured: string[] = [];
  const disk = options.disk ?? {};
  const preview: MakeSitePreview = {
    registryId: REGISTRY_ID,
    namespace: 'io.github.kirin',
    files: await withLedger(),
    leftOut: options.leftOut ?? [],
    servers: 1,
    carriedOnlyBySignedFile: options.skills ?? 0,
  };
  const controller = new SiteController({
    registries: { list: async () => registryList([registry()]) },
    gateway: {
      preview: async request => {
        calls.push(`preview ${request.registryId} ${request.namespace}`);
        return preview;
      },
    },
    folder: {
      view: async () => ({
        exists: options.missing !== true,
        entries: [...Object.keys(disk).map(path => ({ path, kind: 'file' as const })), ...(options.extra ?? [])],
        textOf: async path => disk[path],
      }),
      ensure: async path => {
        ensured.push(path);
      },
    },
    writer: {
      exists: async path => written.has(path) || Object.hasOwn(disk, path.replace('/out/', '')),
      write: async (path, text, overwrite) => {
        written.set(path, text);
        calls.push(`write ${path} ${String(overwrite)}`);
      },
    },
    out: { success: m => out.push(m), warn: m => out.push(m), diagnostic: m => diagnostics.push(m) },
    prompt: { ask: async () => options.answer ?? 'y' },
    interactive: options.interactive ?? true,
    cwd: '/work',
  });
  return { controller, calls, out, diagnostics, written, ensured };
}
const base = { namespace: 'io.github.kirin', out: '/out', yes: true } as const;

describe('fy registry site', () => {
  test('prints every file in full, writes them into the folder, and says nothing was uploaded', async () => {
    const w = await world({ skills: 2, leftOut: [{ name: 'odd', kind: 'mcp', reason: 'no package.' }] });
    await w.controller.make(registry().name, base);
    expect(w.out[0]).toContain('This makes 3 files. Here is every one, in full.');
    expect(w.out[0]).toContain('── v0.1/servers ──');
    expect(w.out[0]).toContain('{"servers":[]}');
    expect(w.out[0]).toContain('Not in this site: odd — no package.');
    expect(w.out[0]).toContain('(2 items here)');
    expect([...w.written.keys()]).toEqual([
      '/out/v0.1/servers',
      '/out/ferretry-registry.json',
      '/out/.ferretry-site.json',
    ]);
    expect(w.ensured).toEqual(['/out', '/out/v0.1']);
    expect(w.out.at(-1)).toContain('Wrote 3 files into /out. Nothing was uploaded.');
  });
  test('relative folders are taken from where fy was run; skills are always mentioned', async () => {
    const w = await world();
    await w.controller.make(REGISTRY_ID, { ...base, out: 'site' });
    expect(w.written.has('/work/site/v0.1/servers')).toBe(true);
    expect(w.out[0]).toContain('Skills are not in this format. The signed file');
  });
  test('a folder it wrote before is written again over the same files', async () => {
    const written = await withLedger();
    const disk = Object.fromEntries(written.map(file => [file.path, file.text]));
    const w = await world({ disk, extra: [{ path: 'v0.1', kind: 'dir' }] });
    await w.controller.make(registry().name, base);
    expect(w.calls.filter(call => call.startsWith('write')).every(call => call.endsWith('true'))).toBe(true);
  });
  test('a folder that is not empty and not its own is refused by name, and nothing is written', async () => {
    const w = await world({ disk: { 'notes.txt': 'mine' } });
    await expect(w.controller.make(registry().name, base)).rejects.toThrow(/not empty[\s\S]*notes\.txt/u);
    expect(w.written.size).toBe(0);
  });
  test('asks first off --yes, and a no, or a terminal with nobody to ask, writes nothing', async () => {
    const no = await world({ answer: 'n' });
    await expect(no.controller.make(registry().name, { ...base, yes: false })).rejects.toThrow(
      'cancelled — nothing was written',
    );
    const nobody = await world({ interactive: false });
    await expect(nobody.controller.make(registry().name, { ...base, yes: false })).rejects.toThrow('pass --yes');
    const yes = await world({ answer: 'YES' });
    await yes.controller.make(registry().name, { ...base, yes: false });
    expect(yes.written.size).toBe(3);
    expect(no.written.size + nobody.written.size).toBe(0);
  });
  test('--json keeps stdout to one payload', async () => {
    const w = await world();
    await w.controller.make(registry().name, { ...base, json: true });
    expect(JSON.parse(w.out.at(-1) ?? '')).toMatchObject({
      folder: '/out',
      servers: 1,
      files: ['v0.1/servers', 'ferretry-registry.json', '.ferretry-site.json'],
    });
    expect(w.diagnostics).toHaveLength(1);
  });
  test('says what is missing before it asks the daemon anything', async () => {
    const w = await world();
    await expect(w.controller.make(registry().name, { out: '/out' })).rejects.toThrow('--namespace');
    await expect(w.controller.make(registry().name, { namespace: 'io.github.kirin' })).rejects.toThrow('--out');
    await expect(
      w.controller.make(registry().name, { namespace: 'io.modelcontextprotocol.x', out: '/out' }),
    ).rejects.toThrow(/--namespace: /u);
    await expect(w.controller.make(registry().name, { namespace: '', out: '/out' })).rejects.toThrow(/--namespace/u);
    expect(w.calls).toEqual([]);
  });
  test('the gateway checks the request and parses the answer', async () => {
    const sent: unknown[] = [];
    const preview = {
      registryId: REGISTRY_ID,
      namespace: 'io.github.kirin',
      files: [{ path: 'v0.1/servers', text: '{}' }],
      leftOut: [],
      servers: 0,
      carriedOnlyBySignedFile: 0,
    };
    const gateway = new ClientSiteGateway({
      call: async (route, init) => {
        sent.push([route, (init as { body: unknown }).body]);
        return preview as never;
      },
    });
    expect(await gateway.preview({ registryId: REGISTRY_ID, namespace: 'io.github.kirin' })).toEqual(preview as never);
    expect(sent).toEqual([
      ['POST /v1/registry-site/preview', { registryId: REGISTRY_ID, namespace: 'io.github.kirin' }],
    ]);
    await expect(gateway.preview({ registryId: 'x', namespace: 'io.github.kirin' })).rejects.toThrow();
  });
});
