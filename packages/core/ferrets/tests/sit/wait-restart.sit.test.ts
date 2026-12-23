import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import type { DaemonRegistry } from '../../../../../scripts/test/two-release/releases.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';
import { FerretTokensSchema } from '../../contract/state.ts';

// A `fy wait` of a lead ferret that is in progress while the daemon stops and comes back over the same home. Real CLI
// process, real daemon, found only through the run record (FY_HOME, no FY_URL) with the lead's own `fys_` credential, as
// a real ferret's pane does. Nothing here is alive (no pane, no harness), and a record that says "working" with no pane
// is ended at boot, so the helper is already finished and the wait is kept open by `--until-marker` on a file that does
// not exist yet; creating the file ends it. The wait is proven in flight by what it says on stderr, never by a sleep.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
const LEAD_TOKEN = `fys_${randomBytes(32).toString('base64url')}`;
let registry: DaemonRegistry;
let daemon: StartedDaemon;
let scratch: string;

beforeEach(async () => {
  registry = await realDaemonRegistry();
  scratch = await mkdtemp(join(tmpdir(), 'fy-wait-restart-'));
  daemon = await startDaemon({ name: 'A', daemon: registry } as never, {
    version: '5.0.0',
    seed: async home => {
      const folder = join(home, 'work');
      await mkdir(folder, { recursive: true });
      for (const [id, role, parent, state] of [
        ['lead-1', 'lead', undefined, 'starting'],
        ['kid-1', 'helper', 'lead-1', 'stopped'],
      ] as const) {
        const dir = join(home, 'state', 'ferrets', id);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(
          join(dir, 'ferret.json'),
          JSON.stringify(
            FerretRecordSchema.parse({
              format: 1,
              id,
              name: id,
              role,
              ...(parent === undefined ? {} : { parent }),
              mode: 'auto',
              harness: 'claude-code',
              runner: 'tmux',
              folder,
              state,
              birth: 'person',
              ...(state === 'stopped' ? { cause: { kind: 'completed' } } : {}),
              createdAt: AT,
              stateAt: AT,
            }),
          ),
          { mode: 0o600 },
        );
      }
      // `signal done` leaves the stop (cause completed) on the record and the moment it said so in waiting.json.
      await writeFile(
        join(home, 'state', 'ferrets', 'kid-1', 'waiting.json'),
        JSON.stringify({ format: 1, finishedAt: AT }),
        { mode: 0o600 },
      );
      await writeFile(
        join(home, 'state', 'ferrets', 'tokens.json'),
        JSON.stringify(
          FerretTokensSchema.parse({
            format: 1,
            tokens: [{ ferret: 'lead-1', digest: createHash('sha256').update(LEAD_TOKEN).digest('hex'), issuedAt: AT }],
          }),
        ),
        { mode: 0o600 },
      );
    },
  });
}, 120_000);

afterEach(async () => {
  await daemon?.stop();
  await rm(scratch, { recursive: true, force: true });
});

/** A real `fy wait kid-1 --until-marker <marker>` as the lead ferret (or the person at the machine), with what it has said on stderr so far. */
function lead(marker: string, asPerson = false) {
  const child = Bun.spawn(
    [process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), 'wait', 'kid-1', '--until-marker', marker],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        FY_HOME: daemon.home,
        FY_URL: '',
        FY_TOKEN: '',
        FY_SESSION_ID: asPerson ? '' : 'lead-1',
        FY_SESSION_TOKEN: asPerson ? '' : LEAD_TOKEN,
      },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 100_000,
    },
  );
  let err = '';
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr) err += decoder.decode(chunk, { stream: true });
  })();
  const out = new Response(child.stdout).text();
  return {
    said: () => err,
    /** Resolves once stderr holds `text`; a wait that ended first is the failure, with what it said. */
    async hasSaid(text: string): Promise<void> {
      const until = Date.now() + 60_000;
      while (!err.includes(text)) {
        if (child.exitCode !== null)
          throw new Error(`the wait ended (${String(child.exitCode)}) before saying "${text}": ${err}`);
        if (Date.now() > until) throw new Error(`the wait never said "${text}": ${err}`);
        await Bun.sleep(25);
      }
    },
    async ended() {
      const code = await child.exited;
      return { code, out: await out, err };
    },
  };
}

test('the same build comes back: the wait goes on through the restart and ends normally when its file appears', async () => {
  const marker = join(scratch, 'deliverable');
  const wait = lead(marker);
  await wait.hasSaid('still waiting for it');

  daemon = await daemon.restart(undefined, async () => await wait.hasSaid('daemon restarting'));
  await writeFile(marker, 'here');

  const ended = await wait.ended();
  expect([ended.code, ended.out], ended.err + daemon.diagnose()).toEqual([0, 'kid-1 is stopped\n']);
  expect(ended.err).not.toContain('daemon restart`');
  expect(ended.err).not.toContain('restarted;');
}, 180_000);

test('the machine comes back on another build: exit 69 and one plain sentence saying to wait again, with no daemon restart in it', async () => {
  const marker = join(scratch, 'deliverable');
  const wait = lead(marker);
  await wait.hasSaid('still waiting for it');

  const asks = registry.contractHashes.asks as { canonical: string; effective: string };
  const another = {
    ...registry,
    contractHashes: { ...registry.contractHashes, asks: { ...asks, effective: 'another-build' } },
  } as DaemonRegistry;
  daemon = await daemon.restart(
    { name: 'A', daemon: another } as never,
    async () => await wait.hasSaid('daemon restarting'),
  );

  const ended = await wait.ended();
  expect(ended.code, ended.err + daemon.diagnose()).toBe(69);
  expect(ended.out).toBe('kid-1 is stopped\n');
  expect(ended.err).toContain('wait again');
  expect(ended.err).toContain('kid-1');
  expect(ended.err).not.toContain('fy daemon restart');
}, 180_000);

test('a person’s shell, which waits out no restart itself, looks while no address is recorded and goes on when the daemon is back', async () => {
  const marker = join(scratch, 'deliverable');
  const wait = lead(marker, true);
  await wait.hasSaid('still waiting for it');

  // A person's look prints no notice when it meets the gap, so the daemon stays away longer than the longest pause between
  // two looks of a wait this young; what proves the wait went on is that it ends normally below, not this pause.
  daemon = await daemon.restart(undefined, async () => await Bun.sleep(4_000));
  await writeFile(marker, 'here');

  const ended = await wait.ended();
  expect([ended.code, ended.out], ended.err + daemon.diagnose()).toEqual([0, 'kid-1 is stopped\n']);
}, 180_000);
