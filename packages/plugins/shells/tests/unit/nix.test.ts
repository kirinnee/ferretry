import { describe, expect, test } from 'bun:test';
import type { SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import { nixTool } from '../../daemon/adapters/nix.ts';
import { flakeFacts } from './support.ts';

const spawnWith = (answer: (args: readonly string[]) => SpawnResult | Error) => {
  const calls: { program: string; args: readonly string[] }[] = [];
  const spawn = {
    run: async (program: string, args: readonly string[]) => {
      calls.push({ program, args });
      const result = answer(args);
      if (result instanceof Error) throw result;
      return result;
    },
  } as unknown as SpawnPort;
  return { tool: nixTool(spawn), calls };
};
const out = (stdout: string, exitCode = 0, stderr = ''): SpawnResult => ({ exitCode, signal: null, stdout, stderr });

describe('nix over the spawn port', () => {
  test('a nix on the machine is reported with its version', async () => {
    const { tool, calls } = spawnWith(() => out('nix (Nix) 2.24.1\n'));
    expect(await tool.facts()).toEqual({ present: true, version: '2.24.1', path: 'nix' });
    expect(calls[0]).toEqual({ program: 'nix', args: ['--version'] });
  });

  test('no nix (the program cannot be run) says what ferrets use instead and how to fix it', async () => {
    const { tool } = spawnWith(() => new Error('ENOENT'));
    const facts = await tool.facts();
    expect(facts.present).toBe(false);
    expect(!facts.present && facts.consequence).toContain('tools already on this machine');
  });

  test('flake metadata asks nix with the features on, and reads the locked facts', async () => {
    const facts = flakeFacts();
    const { tool, calls } = spawnWith(() =>
      out(JSON.stringify({ url: facts.url, locked: { rev: facts.rev, narHash: facts.narHash } })),
    );
    expect(await tool.flakeMetadata('github:me/shells')).toEqual({ ok: true, value: facts });
    expect(calls[0]?.args).toEqual([
      '--extra-experimental-features',
      'nix-command flakes',
      'flake',
      'metadata',
      '--json',
      'github:me/shells',
    ]);
  });

  test('a failing nix answers with the end of its own words, bounded', async () => {
    const { tool } = spawnWith(() => out('', 1, `${'noise\n'.repeat(200)}error: flake not found`));
    const result = await tool.flakeMetadata('github:me/nope');
    expect(!result.ok && result.error).toContain('error: flake not found');
    expect(!result.ok && result.error.length).toBeLessThanOrEqual(600);
  });

  test('a build answers the environment, or the failure', async () => {
    const good = spawnWith(() => out(JSON.stringify({ variables: { PATH: { type: 'exported', value: '/p' } } })));
    expect(await good.tool.devEnv(['print-dev-env'])).toEqual({ ok: true, value: { PATH: '/p' } });
    const bad = spawnWith(() => out('', 1, 'error: build of x failed'));
    expect((await bad.tool.devEnv(['print-dev-env'])).ok).toBe(false);
    const missing = spawnWith(() => new Error('gone'));
    expect((await missing.tool.devEnv([])).ok).toBe(false);
  });
});

const determinateMetadata = await Bun.file(
  new URL('../fixtures/determinate-git-metadata.json', import.meta.url),
).text();

test('real Determinate Git metadata without narHash prefetches the resolved revision and pins the returned hash', async () => {
  const doc = JSON.parse(determinateMetadata);
  const hash = 'sha256-3niVhq1s0yt4PCQ/vnnVMv/RA0yXMf/eBWWJQmQiZfQ=';
  const { tool, calls } = spawnWith(args =>
    args.includes('metadata')
      ? out(determinateMetadata)
      : out(JSON.stringify({ hash, locked: { ...doc.locked, narHash: hash }, storePath: '/nix/store/fixture-source' })),
  );
  const result = await tool.flakeMetadata(doc.originalUrl);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.rev).toBe(doc.locked.rev);
  expect(result.value.narHash).toBe(hash);
  const url = new URL(result.value.url);
  expect(url.searchParams.get('rev')).toBe(doc.locked.rev);
  expect(url.searchParams.get('narHash')).toBe(hash);
  expect(calls).toHaveLength(2);
  expect(calls[1]?.args).toEqual([
    '--extra-experimental-features',
    'nix-command flakes',
    'flake',
    'prefetch',
    '--json',
    doc.url,
  ]);
});

test('prefetch failures, absent hashes and invalid hashes never make a usable flake', async () => {
  for (const response of [
    out('', 1, 'fetch failed'),
    out('not json'),
    out('{}'),
    out('{"hash":"md5-no"}'),
    out('null'),
  ]) {
    const { tool } = spawnWith(args => (args.includes('metadata') ? out(determinateMetadata) : response));
    expect((await tool.flakeMetadata('git+file:///fixture')).ok).toBe(false);
  }
});

test('prefetch cannot replace invalid metadata hashes or invent a missing revision', async () => {
  for (const locked of [{ narHash: 'md5-no', rev: JSON.parse(determinateMetadata).locked.rev }, {}]) {
    const { tool, calls } = spawnWith(() => out(JSON.stringify({ ...JSON.parse(determinateMetadata), locked })));
    expect((await tool.flakeMetadata('git+file:///fixture')).ok).toBe(false);
    expect(calls).toHaveLength(1);
  }
});

describe('nix run by the path the locator found', () => {
  test('every call runs that absolute path, asked again each time (a nix installed later is used at once)', async () => {
    const calls: string[] = [];
    const spawn = {
      run: async (program: string) => {
        calls.push(program);
        return out(program === 'nix' ? '' : 'nix (Nix) 2.24.1\n', program === 'nix' ? 1 : 0);
      },
    } as unknown as SpawnPort;
    let found = 'nix';
    const tool = nixTool(spawn, async () => found);

    expect((await tool.facts()).present).toBe(false);
    found = '/nix/var/nix/profiles/default/bin/nix';
    expect(await tool.facts()).toEqual({ present: true, version: '2.24.1', path: found });
    await tool.devEnv(['print-dev-env']);

    expect(calls).toEqual(['nix', found, found]);
  });
});

describe('the default nixpkgs of a package list', () => {
  const REV = 'c'.repeat(40);
  const TARBALL_HASH = `sha256-${'T'.repeat(43)}=`;
  const GITHUB_HASH = `sha256-${'G'.repeat(43)}=`;
  const github = `github:NixOS/nixpkgs/${REV}`;
  // Made-up, with no real names: the channel tarball names its revision only in `locked.rev`, never in its address.
  const tarball = JSON.stringify({
    url: 'https://example.invalid/channels/nixexprs.tar.xz?lastModified=1&narHash=sha256-TTTT',
    locked: { rev: REV, narHash: TARBALL_HASH },
  });
  const githubAnswer = (rev = REV, withHash = true) =>
    JSON.stringify({
      url: `${github.replace(REV, rev)}?narHash=${encodeURIComponent(GITHUB_HASH)}`,
      locked: { rev, ...(withHash ? { narHash: GITHUB_HASH } : {}) },
    });
  const answers = (second: SpawnResult) => (args: readonly string[]) =>
    args.at(-1) === github ? second : out(tarball);

  test('the tarball answer names a revision only in locked.rev: a second ask for the github tree is made and ITS hash is locked', async () => {
    const { tool, calls } = spawnWith(answers(out(githubAnswer())));
    const result = await tool.defaultNixpkgs();
    expect(result.ok && result.value.rev).toBe(REV);
    expect(result.ok && result.value.narHash).toBe(GITHUB_HASH);
    expect(result.ok && result.value.narHash).not.toBe(TARBALL_HASH);
    expect(calls.map(call => call.args.at(-1))).toEqual(['nixpkgs', github]);
  });

  test('a second answer that names another revision, fails, or has no hash is a plain refusal', async () => {
    const other = spawnWith(answers(out(githubAnswer('d'.repeat(40)))));
    const wrong = await other.tool.defaultNixpkgs();
    expect(!wrong.ok && wrong.error).toContain('another revision');
    const failed = spawnWith(answers(out('', 1, 'error: unable to download')));
    expect((await failed.tool.defaultNixpkgs()).ok).toBe(false);
    const noHash = spawnWith(args => (args.at(-1) === github ? out(githubAnswer(REV, false)) : out(tarball)));
    // The hash is prefetched when metadata omits it; a prefetch with no hash is refused too.
    const prefetchedNothing = await noHash.tool.defaultNixpkgs();
    expect(prefetchedNothing.ok).toBe(false);
    const broken = spawnWith(() => new Error('gone'));
    expect((await broken.tool.defaultNixpkgs()).ok).toBe(false);
  });

  test('the first ask failing, or naming no revision at all, ends there: nothing is asked twice', async () => {
    const failing = spawnWith(() => out('', 1, 'error: offline'));
    expect((await failing.tool.defaultNixpkgs()).ok).toBe(false);
    expect(failing.calls).toHaveLength(1);
    const none = spawnWith(() => out(JSON.stringify({ url: 'https://example.invalid/x.tar.xz', locked: {} })));
    const refused = await none.tool.defaultNixpkgs();
    expect(!refused.ok && refused.error).toContain('no revision');
    expect(none.calls).toHaveLength(1);
    const text = spawnWith(() => out('not json'));
    expect((await text.tool.defaultNixpkgs()).ok).toBe(false);
  });

  test('the old answer (an address pinned by its revision) is asked ONCE, as today', async () => {
    const facts = flakeFacts(REV, GITHUB_HASH, 'github:NixOS/nixpkgs');
    const { tool, calls } = spawnWith(() =>
      out(JSON.stringify({ url: facts.url, locked: { rev: facts.rev, narHash: facts.narHash } })),
    );
    expect(await tool.defaultNixpkgs()).toEqual({ ok: true, value: facts });
    expect(calls).toHaveLength(1);
  });

  test('a flake somebody names by hand, even one that answers like the tarball, stays refused and is asked once', async () => {
    const { tool, calls } = spawnWith(() => out(tarball));
    const result = await tool.flakeMetadata('nixpkgs');
    expect(!result.ok && result.error).toContain('no revision');
    expect(calls).toHaveLength(1);
  });
});
