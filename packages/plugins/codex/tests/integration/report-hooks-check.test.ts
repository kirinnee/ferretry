import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Clock, FencedPath } from '@ferretry/kernel/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { HostReportHooksCheck, type ReportHooksCheckPorts } from '../../daemon/adapters/report-hooks-check.ts';
import { realClock } from '../support/ports.ts';

const temps: string[] = [];
afterAll(async () => {
  for (const path of temps) await rm(path, { recursive: true, force: true });
});

/**
 * A stand-in Codex: it lists the hooks of its own `-c hooks=` flag, trusting the places that have a trust entry. The real one is
 * asked in the SIT (`tests/sit/report-hooks.test.ts`); here every way it can fail to answer is.
 */
const STAND_IN = (behaviour: string) => `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs');
appendFileSync(process.env.HOME + '/../seen.jsonl', JSON.stringify({ pid: process.pid, args: process.argv.slice(2), env: process.env, cwd: process.cwd(), codexHome: existsSync(process.env.CODEX_HOME) }) + '\\n');
const behaviour = ${JSON.stringify(behaviour)};
if (behaviour === 'dies') process.exit(1);
const hooks = Bun.TOML.parse(process.argv.at(-1)).hooks;
const label = { Stop: 'stop', PermissionRequest: 'permission_request', PreCompact: 'pre_compact', PostCompact: 'post_compact', UserPromptSubmit: 'user_prompt_submit', PreToolUse: 'pre_tool_use' };
const listed = Object.entries(label).flatMap(([event, name]) => hooks[event].map((group, at) => {
  const key = '/<session-flags>/config.toml:' + name + ':' + at + ':0';
  const known = behaviour === 'another-hash' ? undefined : hooks.state[key];
  return { key, command: group.hooks[0].command, enabled: true, trustStatus: known === undefined && behaviour !== 'trusts-all' ? 'untrusted' : 'trusted' };
}));
console.error('a complaint that must reach no log');
let text = '';
for await (const chunk of process.stdin) {
  text += new TextDecoder().decode(chunk);
  if (behaviour === 'silent' || !text.includes('hooks/list')) continue;
  if (behaviour === 'not-json') { console.log('hello'); continue; }
  console.log(JSON.stringify({ id: 1, result: {} }));
  console.log(JSON.stringify({ method: 'some/notification' }));
  if (behaviour === 'refuses') console.log(JSON.stringify({ id: 2, error: { code: -32601, message: 'no such method' } }));
  else console.log(JSON.stringify({ id: 2, result: { data: [{ hooks: listed }] } }));
}
`;

async function world(behaviour: string, ports: Partial<ReportHooksCheckPorts> = {}) {
  const base = await mkdtemp(join(tmpdir(), 'fy-hooks-check-'));
  temps.push(base);
  const binary = join(base, 'codex');
  await writeFile(binary, STAND_IN(behaviour));
  await chmod(binary, 0o700);
  const warnings: string[] = [];
  const check = new HostReportHooksCheck({
    spawn: bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin', OF_THE_DAEMON: 'must not reach the child' }),
    clock: realClock(),
    workspace: {
      resolve: (relative: string) => ok(join(base, relative) as FencedPath),
      makeDirectory: async path => {
        await mkdir(path, { recursive: true });
      },
    },
    runnable: async () => true,
    environment: async name => process.env[name],
    clientVersion: '5.0.0',
    warn: message => warnings.push(message),
    ...ports,
  });
  const seen = async () =>
    (await readFile(join(base, 'seen.jsonl'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(line => line !== '')
      .map(
        line =>
          JSON.parse(line) as {
            pid: number;
            args: string[];
            env: Record<string, string>;
            cwd: string;
            codexHome: boolean;
          },
      );
  return { base, binary, check, warnings, seen };
}

/** The child really ended: a check that only gave up on it would leave one more Codex running after every daemon start. */
const gone = async (pid: number | undefined): Promise<void> => {
  if (pid === undefined) throw new Error('no child was started');
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let waited = 0; alive(); waited += 10) {
    if (waited > 5_000) throw new Error(`the child ${String(pid)} still runs`);
    await Bun.sleep(10);
  }
};

describe('asking a Codex whether it trusts exactly our report hooks', () => {
  test('is a yes for a Codex that trusts the six places we name and not the stranger', async () => {
    const w = await world('honest');
    expect(await w.check.trusted(w.binary, '0.174.0')).toBe(true);
    expect(w.warnings).toEqual([]);
    const [child, ...more] = await w.seen();
    expect(more).toEqual([]);
    expect(child?.args.slice(0, 3)).toEqual(['app-server', '--stdio', '-c']);
    expect(child?.args.join(' ')).not.toContain('bypass');
    // An empty home of its own, there before it starts; no login, no network.
    expect(child?.env.HOME).toBe(join(w.base, 'home'));
    expect(child?.env.CODEX_HOME).toBe(join(w.base, 'home/.codex'));
    expect(child?.codexHome).toBe(true);
    expect(child?.env.HTTPS_PROXY).toBe('http://127.0.0.1:9');
    expect(child?.env).not.toHaveProperty('OF_THE_DAEMON');
    await gone(child?.pid);
  });

  test("says once, in plain words, that Codex's reports are off on a machine with no curl of the system's", async () => {
    const looked: string[] = [];
    const w = await world('honest', {
      runnable: async path => {
        looked.push(path);
        return path === '/bin/sh';
      },
    });
    // The hooks stay approved: they do nothing until there is a curl, and then need no restart.
    expect(await w.check.trusted(w.binary, '0.174.0')).toBe(true);
    expect(await w.check.trusted(w.binary, '0.170.0')).toBe(true);
    expect(w.warnings).toEqual([
      "Codex's reports to Ferretry (turn ended, waiting for you, compaction) are off on this machine: there is no /usr/bin/curl, /bin/curl, /run/current-system/sw/bin/curl. Codex ferrets work as before; install curl there to turn the reports on.",
    ]);
    expect(looked).toEqual(['/usr/bin/curl', '/bin/curl', '/run/current-system/sw/bin/curl', '/bin/sh']);
  });

  test('says nothing when one of the three is there, or when the looks themselves failed', async () => {
    const third = await world('honest', { runnable: async path => path === '/run/current-system/sw/bin/curl' });
    expect(await third.check.trusted(third.binary, '0.174.0')).toBe(true);
    const busy = await world('honest', { runnable: async () => false });
    expect(await busy.check.trusted(busy.binary, '0.174.0')).toBe(true);
    expect([...third.warnings, ...busy.warnings]).toEqual([]);
  });

  for (const behaviour of ['another-hash', 'trusts-all'])
    test(`is a no, said once in the log, for a Codex that ${behaviour === 'trusts-all' ? 'trusts the stranger too' : 'hashes in another way'}`, async () => {
      const w = await world(behaviour);
      expect(await w.check.trusted(w.binary, '0.999.0')).toBe(false);
      expect(await w.check.trusted(w.binary, '0.999.0')).toBe(false);
      expect(w.warnings).toEqual([
        "Codex 0.999.0 does not read the approval of Ferretry's own hooks as expected; its ferrets start without them",
      ]);
    });

  for (const behaviour of ['dies', 'not-json', 'refuses'])
    test(`is no answer for a Codex that ${behaviour}`, async () => {
      const w = await world(behaviour);
      expect(await w.check.trusted(w.binary, '0.174.0')).toBeUndefined();
      expect(w.warnings).toEqual([]);
    });

  test('gives up on a Codex that never answers at its deadline, and at a stop', async () => {
    const deadlines: (() => void)[] = [];
    let cancelled = 0;
    const clock: Pick<Clock, 'after'> = {
      after: (_delay, fire) => {
        deadlines.push(() => fire());
        return () => {
          cancelled++;
        };
      },
    };
    const slow = await world('silent', { clock });
    const pending = slow.check.trusted(slow.binary, '0.174.0');
    while (deadlines.length === 0 || (await slow.seen()).length === 0) await Bun.sleep(5);
    deadlines[0]?.();
    expect(await pending).toBeUndefined();
    expect(cancelled).toBe(1);
    await gone((await slow.seen())[0]?.pid);

    const controller = new AbortController();
    const stopped = await world('silent', { signal: controller.signal });
    const held = stopped.check.trusted(stopped.binary, '0.174.0');
    while ((await stopped.seen()).length === 0) await Bun.sleep(5);
    controller.abort();
    expect(await held).toBeUndefined();
    await gone((await stopped.seen())[0]?.pid);
    // After the stop nothing is started at all.
    expect(await stopped.check.trusted(stopped.binary, '0.174.0')).toBeUndefined();
    expect(await stopped.seen()).toHaveLength(1);
  });

  test('starts nothing for a release our hooks are not made for, or without a folder of its own', async () => {
    const old = await world('honest');
    expect(await old.check.trusted(old.binary, '0.145.0')).toBe(true);
    expect(await old.seen()).toEqual([]);
    const homeless = await world('honest', {
      workspace: { resolve: () => err('outside-roots' as never), makeDirectory: async () => undefined },
    });
    expect(await homeless.check.trusted(homeless.binary, '0.174.0')).toBeUndefined();
    expect(await homeless.seen()).toEqual([]);
  });
});
