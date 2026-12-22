import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import { localQr } from '@ferretry/std/qr';
import { BlockQrEncoder } from '../../../cli/adapters/qr.ts';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';
import { REGISTRY_ID, registry, registryFile, registryList, skillItem } from './registry/fixtures.ts';
import { mintResponse } from './registry-share/fixtures.ts';

interface Sent {
  readonly route: string;
  readonly init?: unknown;
}

function harness(
  answers: Record<string, unknown> = {},
  extras: { prompt?: (question: string) => Promise<string | undefined>; isTty?: boolean } = {},
) {
  const sent: Sent[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      sent.push({ route, ...(init === undefined ? {} : { init }) });
      const answer = answers[route];
      if (answer instanceof Error) throw answer;
      return answer as never;
    },
    subscribe: () => () => {},
  };
  const build = cli.build;
  if (build === undefined) throw new Error('the registries cli half has no build');
  const verbs = build({
    manifest,
    client,
    io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t), isTty: extras.isTty ?? false },
    ...(extras.prompt === undefined ? {} : { prompt: extras.prompt }),
  } as never).verbs as Record<string, (i: VerbInvocation) => Promise<number>>;
  const run = (verb: string, args: string[] = [], options: VerbInvocation['options'] = {}) =>
    (verbs[verb] as (i: VerbInvocation) => Promise<number>)({ args, options });
  return { sent, out, err, run, verbs };
}

describe('fy registry / fy member', () => {
  test('every verb the manifest declares has a handler', () => {
    expect(Object.keys(harness().verbs).toSorted()).toEqual(manifest.actions.cli.map(verb => verb.verb).toSorted());
  });

  test('fy registry site asks the daemon to make the files, and writes nothing without a folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fy-site-verb-'));
    try {
      const preview = {
        registryId: REGISTRY_ID,
        namespace: 'io.github.kirin',
        files: [{ path: 'v0.1/servers', text: '{"servers":[]}\n' }],
        leftOut: [],
        servers: 0,
        carriedOnlyBySignedFile: 0,
      };
      const { run, sent, err, out } = harness({
        'GET /v1/registries': registryList(),
        'POST /v1/registry-site/preview': preview,
      });
      expect(await run('registry site', [REGISTRY_ID], { out: dir })).toBe(1);
      expect(err.at(-1)).toContain('--namespace');
      expect(await run('registry site', [REGISTRY_ID], { namespace: 'io.github.kirin', out: dir, yes: true })).toBe(0);
      expect(sent.map(call => call.route)).toContain('POST /v1/registry-site/preview');
      expect(await readFile(join(dir, 'v0.1', 'servers'), 'utf8')).toBe('{"servers":[]}\n');
      expect(out.join('\n')).toContain('Nothing was uploaded');
      expect(await run('registry site', [])).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a verb missing its positionals answers 2 with its usage, and sends nothing', async () => {
    const { run, err, sent } = harness();
    expect(await run('registry rename', ['only-one'])).toBe(2);
    expect(err[0]).toContain('usage: fy registry rename <registry> <name>');
    expect(sent).toEqual([]);
  });

  test('fy item ls sends the search it was given, and a missing id answers 2 with its usage', async () => {
    const { run, sent, out, err } = harness({ 'GET /v1/registry-find': { items: [], lists: [], indexing: false } });
    expect(await run('item ls', [], { type: 'mcp', search: 'pdf', downloaded: true })).toBe(0);
    expect(sent).toEqual([
      { route: 'GET /v1/registry-find', init: { query: { q: 'pdf', kind: 'mcp', installed: 'true' } } },
    ]);
    expect(out.join('')).toContain('Nothing found.');
    expect(await run('item show')).toBe(2);
    expect(err[0]).toContain('usage: fy item show <id> [--json]');
    expect(await run('item get')).toBe(2);
  });

  test('ls asks for the source check and prints the list', async () => {
    const { run, sent, out } = harness({ 'GET /v1/registries': registryList() });
    expect(await run('registry ls')).toBe(0);
    expect(sent[0]).toEqual({ route: 'GET /v1/registries', init: { query: { sourceState: '1' } } });
    expect(out.join('\n')).toContain(registry().name);
  });

  test('D-47 ls ends its output with a newline, the empty answer included', async () => {
    const filled = harness({ 'GET /v1/registries': registryList() });
    await filled.run('registry ls');
    expect(filled.out.join('').endsWith('\n')).toBe(true);
    const empty = harness({ 'GET /v1/registries': { ...registryList(), registries: [] } });
    await empty.run('registry ls');
    expect(empty.out.join('')).toMatch(/Make one with: fy registry create <name>\n$/u);
  });

  test('-y is --yes: a delete goes ahead off a terminal', async () => {
    const { run, sent } = harness({
      'GET /v1/registries': registryList(),
      'DELETE /v1/registries/:id': { registryId: REGISTRY_ID },
    });
    expect(await run('registry rm', [REGISTRY_ID], { y: true })).toBe(0);
    expect(sent.map(call => call.route)).toEqual(['GET /v1/registries', 'DELETE /v1/registries/:id']);
  });

  test('with no one to ask, a change needs --yes and is not sent', async () => {
    const { run, sent, err } = harness({ 'GET /v1/registries': registryList() });
    expect(await run('registry rm', [REGISTRY_ID])).toBe(1);
    expect(err[0]).toContain('pass --yes');
    expect(sent.map(call => call.route)).toEqual(['GET /v1/registries']);
  });

  test('a person at a terminal answers the question through the shell prompt', async () => {
    const asked: string[] = [];
    const { run, sent } = harness(
      { 'GET /v1/registries': registryList(), 'DELETE /v1/registries/:id': { registryId: REGISTRY_ID } },
      {
        isTty: true,
        prompt: async question => {
          asked.push(question);
          return 'y';
        },
      },
    );
    expect(await run('registry rm', [REGISTRY_ID])).toBe(0);
    expect(asked[0]).toContain('[y/N]');
    expect(sent.at(-1)?.route).toBe('DELETE /v1/registries/:id');
  });

  test('export writes the signed file itself when the shell hands this half no file writer (v4 parity)', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'fy-registry-index-'));
    try {
      const out = join(folder, 'team.registry.json');
      const { run, sent, err } = harness({
        'GET /v1/registries': registryList([registry({ items: [skillItem()] })]),
        'POST /v1/registries/:id/export': registryFile(),
      });
      expect(await run('registry export', [REGISTRY_ID], { yes: true, out })).toBe(0);
      expect(err).toEqual([]);
      expect(sent.some(call => call.route === 'POST /v1/registries/:id/export')).toBe(true);
      const written = JSON.parse(await readFile(out, 'utf8')) as { format: string };
      expect(written.format).toBe('ferretry-catalog-file');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test('install refuses before any preview while the shell hands this half no file reader', async () => {
    const { run, sent, err } = harness();
    expect(
      await run('registry install', ['team.registry.json'], { runtime: 'main', profile: 'default', yes: true }),
    ).toBe(1);
    expect(err.join('\n')).toContain('cannot read a file');
    expect(sent).toEqual([]);
  });

  test("a daemon refusal is the shell's to say: it goes back with its own exit code", async () => {
    const refusal = Object.assign(new Error('the daemon said no'), { status: 403, code: 'forbidden', exitCode: 1 });
    const { run } = harness({ 'GET /v1/registry-shares': refusal });
    await expect(run('registry shares')).rejects.toBe(refusal);
  });

  test('share prints the one-time link with a QR drawn here', async () => {
    const minted = mintResponse();
    const { run, sent, out } = harness({
      'GET /v1/registries': registryList(),
      'POST /v1/registry-shares': minted,
    });
    expect(await run('registry share', [REGISTRY_ID], { member: 'Sam', expires: '1h' })).toBe(0);
    expect(sent.at(-1)).toMatchObject({ route: 'POST /v1/registry-shares', init: { body: { expiresIn: '1h' } } });
    const screen = out.join('\n');
    expect(screen).toContain(minted.link);
    expect(screen).toMatch(/[█▀▄]/u);
  });
});

describe('BlockQrEncoder', () => {
  test('draws the QR the shared encoder computes, a square with a quiet zone, in both sizes', async () => {
    const link = 'https://app.ferretry.test/join#v1;url=x;fp=y;share=z';
    const modules = localQr(link).size + 2;
    const large = (await new BlockQrEncoder().encode(link, 'large')).split('\n');
    const compact = (await new BlockQrEncoder().encode(link, 'compact')).split('\n');
    expect(large).toHaveLength(modules);
    for (const line of large) expect(Array.from(line)).toHaveLength(modules * 2);
    expect(compact).toHaveLength(Math.ceil(modules / 2));
    for (const line of compact) expect(Array.from(line)).toHaveLength(modules);
    expect(large[0]).toBe('█'.repeat(modules * 2));
  });
});

test('public on/off and link use the public owner routes', async () => {
  const { run, sent, out } = harness({
    'GET /v1/registries': registryList(),
    'PUT /v1/registries/:id/visibility': registry({ visibility: 'public' }),
    'GET /v1/registries/:id/public-link': { link: 'https://app.example/registry#v1', notice: 'Relay notice.' },
  });
  // Publishing needs a passkey a terminal cannot give: "on" is refused with where to go, and sends nothing.
  expect(await run('registry public', [REGISTRY_ID, 'on'])).toBe(1);
  expect(await run('registry public', [REGISTRY_ID, 'off'])).toBe(0);
  expect(await run('registry link', [REGISTRY_ID])).toBe(0);
  expect(sent.filter(call => call.route === 'PUT /v1/registries/:id/visibility').map(call => call.init)).toEqual([
    { params: { id: REGISTRY_ID }, body: { visibility: 'members' } },
  ]);
  expect(out.join('')).toContain('Public sharing stopped');
  expect(out.join('')).toContain('https://app.example/registry#v1');
});
