import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { LaunchParts, Runners, type RunSpec } from '../../../../ferrets/contract/index.ts';
import { FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

const FAKE_AGY = new URL('../../../../../plugins/antigravity/tests/fixtures/bin/agy', import.meta.url).pathname;

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

/**
 * THE WAY BACK for several runtimes on the one sign-in of this computer (`feat/second-same-account`).
 *
 * This file is written to pass on BOTH builds, and it is run on the build before (cfb055d8a6, which allowed ONE such runtime) as
 * well as on the new one: the home a new build leaves (two runtime files, both naming the computer's own sign-in) is met by an
 * older build. The older build may refuse the second one, with its sentence; it must start, keep the first one running, and
 * never lose or rewrite a file. The new build starts both (`antigravity-start.test.ts` holds that, strictly).
 */
test('a home with two runtimes on the one machine sign-in: the build before starts, runs the first, may refuse the second, rewrites nothing', async () => {
  const specs: RunSpec[] = [];
  const runner = new (class extends FakeRunner {
    override async start(spec: RunSpec) {
      specs.push(spec);
      return await super.start(spec);
    }
  })();
  const terminals = implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Runner fixture',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );
  const noParts = implementDaemon(
    definePlugin({
      id: 'parts-fixture',
      title: 'No launch parts',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: LaunchParts }] },
    }),
    { build: () => ({ hooks: { 'launch.parts': () => [] } }) },
  );
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      real('vault'),
      real('ferrets'),
      real('logins'),
      real('runtimes'),
      real('antigravity'),
      terminals,
      noParts,
    ],
    hostAntigravityHome: '/harness-home/agy',
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), asks: new StubAsksV2() },
    config: {
      'harness-antigravity.yaml': { binary: FAKE_AGY },
      runtimes: {
        agy: { harness: 'antigravity', login: 'antigravity', profile: 'plain', channel: 'typed' },
        'agy-two': { harness: 'antigravity', login: 'antigravity', profile: 'plain', channel: 'typed' },
      },
      profiles: { plain: { contents: [] } },
    },
    spawn: program => {
      if (basename(program) !== 'agy') return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      const ran = spawnSync(program, ['--version'], { encoding: 'utf8' });
      return { exitCode: ran.status ?? 1, signal: null, stdout: ran.stdout, stderr: ran.stderr };
    },
  });
  host.putRoot('harness-home', 'agy/antigravity-oauth-token-unified', 'fake agy');
  try {
    const files = async () =>
      await Promise.all(
        ['runtimes/agy.yaml', 'runtimes/agy-two.yaml', 'profiles/plain.yaml'].map(
          async path => (await host.request('GET', `/v1/config/file?path=${path}`)).body,
        ),
      );
    const before = await files();
    // A guard against comparing empty answers: every file was really read.
    for (const text of before) expect(text.length).toBeGreaterThan(20);
    // The daemon is up and answers: the home was read, nothing was thrown away.
    const listed = await host.request('GET', '/v1/runtimes');
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.json<{ runtimes: { name: string }[] }>().runtimes.map(row => row.name)).toContain('agy');
    const start = (name: string, runtime: string) =>
      host.request('POST', '/v1/ferrets', {
        headers: { 'x-fy-request-id': `r-${Math.random().toString(36).slice(2)}` },
        body: { name, folder: '/work/project', mode: 'interactive', runtime },
      });
    // The first runtime runs on the sign-in of this computer, as it always did.
    const first = await start('fern', 'agy');
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(specs[0]?.harness).toBe('antigravity');
    // The second: the new build starts it; the build before refuses it in its own sentence. Never a crash, never another account.
    const second = await start('fern2', 'agy-two');
    expect(second.status).toBeLessThan(500);
    if (second.status === 201) expect(specs).toHaveLength(2);
    else {
      expect(JSON.stringify(second.body)).toContain('use runtime agy instead');
      expect(specs).toHaveLength(1);
    }
    // Whatever was answered, every file is exactly as it was written, and no login record or token copy appeared.
    expect(await files()).toEqual(before);
    expect(
      host.rootText('agent-homes', 'fern/home/.gemini/antigravity-cli/antigravity-oauth-token-unified'),
    ).toBeUndefined();
    expect(
      host.rootText('agent-homes', 'fern2/home/.gemini/antigravity-cli/antigravity-oauth-token-unified'),
    ).toBeUndefined();
  } finally {
    await host.stop();
  }
});
