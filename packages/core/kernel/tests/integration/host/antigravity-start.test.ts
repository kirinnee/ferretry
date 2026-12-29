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

test('the real Ferrets + Runtimes start an Antigravity runtime on the machine sign-in, with no login record, and a second runtime on the same sign-in starts too', async () => {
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
    // The owner's own agy sign-in, a fake file in the test world: the runtime shares it in place (no login record).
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
    const start = (body: Record<string, unknown>) =>
      host.request('POST', '/v1/ferrets', {
        headers: { 'x-fy-request-id': `r-${Math.random().toString(36).slice(2)}` },
        body: { name: 'fern', folder: '/work/project', mode: 'interactive', ...body },
      });
    // Naming a Ferretry login on a machine sign-in runtime is refused: nothing spends one.
    const named = await start({ runtime: 'agy', login: 'work' });
    expect(named.status).toBe(409);
    expect(specs).toHaveLength(0);
    // The runtime itself starts: its answer carries no login, so no login kind is asked to hold one.
    const started = await start({ runtime: 'agy' });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(specs).toHaveLength(1);
    expect(specs[0]?.harness).toBe('antigravity');
    expect(specs[0]?.command).toContain('--dangerously-skip-permissions');
    // Google names no default: nothing is pinned, the start is allowed all the same, and the tool starts on its own default.
    expect(specs[0]?.command.join(' ')).not.toContain('--model');
    expect(JSON.stringify(started.body)).not.toContain('"login"');
    // Several runtimes may use the one sign-in of this computer: the hand-written second one starts, on the same harness, with no login.
    const before = (await host.request('GET', '/v1/config/file?path=runtimes/agy-two.yaml')).body;
    // A guard against comparing two empty answers.
    expect(before).toContain('agy');
    const again = await start({ runtime: 'agy-two', name: 'fern2' });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(specs).toHaveLength(2);
    expect(specs[1]?.harness).toBe('antigravity');
    expect(JSON.stringify(again.body)).not.toContain('"login"');
    // The sign-in stays the computer's own: no copy of it was made for the second runtime, and its file is as it was written.
    expect(
      host.rootText('agent-homes', 'fern2/home/.gemini/antigravity-cli/antigravity-oauth-token-unified'),
    ).toBeUndefined();
    expect((await host.request('GET', '/v1/config/file?path=runtimes/agy-two.yaml')).body).toBe(before);
    // A second runtime is also an ordinary proposal now, and its row says whose account it uses, not which program it ran through.
    const second = await host.request('POST', '/v1/runtimes/proposals', {
      body: {
        change: {
          kind: 'runtime.put',
          name: 'agy-three',
          credential: 'antigravity',
          profile: 'plain',
          harness: 'antigravity',
          create: true,
        },
      },
    });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const rows = (await host.request('GET', '/v1/runtimes')).json<{
      runtimes: { name: string; credential: { id: string; label?: string } }[];
    }>().runtimes;
    for (const name of ['agy', 'agy-two'])
      expect(rows.find(row => row.name === name)?.credential).toMatchObject({
        id: 'antigravity',
        label: "this computer's sign-in",
      });
  } finally {
    await host.stop();
  }
});
