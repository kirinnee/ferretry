import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';

// Real CLI and real daemon over disposable records with no harness or pane: a helper says `fy signal done "<words>"`,
// its lead runs `fy wait`, and the words are on stdout — as the lead ferret's own standing and as a person's. A ferret
// that is neither the helper's lead nor the helper still sees the state and gets one line saying why there are no words.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
const WORDS = 'Fixed the parser.\nTests: 12 pass.';
let daemon: StartedDaemon;
let token: string;

beforeAll(async () => {
  daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, {
    version: '5.0.0',
    seed: async home => {
      const folder = join(home, 'work');
      await mkdir(folder, { recursive: true });
      for (const [id, role, parent] of [
        ['lead-1', 'lead', undefined],
        ['kid-1', 'helper', 'lead-1'],
        ['kid-2', 'helper', 'lead-1'],
        ['kid-3', 'helper', 'lead-1'],
        ['other-1', 'lead', undefined],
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
              state: 'stopped',
              // LIMIT: nothing here is alive. No pane or harness can start in this rig, and a record that says "working" with no pane
              // is ended at boot. So each helper is one whose done-stop landed but whose finishedAt did not, which its own
              // `fy signal done` then finishes; a helper really started by `fy new` is proved by another run.
              cause: { kind: id.startsWith('kid-') && id !== 'kid-2' ? 'completed' : 'stopped' },
              createdAt: AT,
              stateAt: AT,
            }),
          ),
          { mode: 0o600 },
        );
      }
    },
  });
  token = await daemon.adminToken();
}, 120_000);

afterAll(async () => await daemon?.stop());

/** One real `fy` run; `as` is the ferret whose standing it runs with (none: the person at the machine). */
async function cli(args: string[], as?: string) {
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      FY_HOME: daemon.home,
      FY_URL: daemon.url,
      FY_TOKEN: token,
      ...(as === undefined ? { FY_SESSION_ID: '' } : { FY_SESSION_ID: as }),
    },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 60_000,
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}

test('a helper says done with words; its lead and a person both wait and get the words on stdout', async () => {
  const said = await cli(['signal', 'done', WORDS], 'kid-1');
  expect(said.code, said.err + daemon.diagnose()).toBe(0);

  const lead = await cli(['wait', 'kid-1', '--timeout', '30'], 'lead-1');
  expect([lead.code, lead.out, lead.err]).toEqual([0, `kid-1 is stopped\n\n${WORDS}\n`, '']);

  const person = await cli(['wait', 'kid-1', '--timeout', '30']);
  expect([person.code, person.out, person.err]).toEqual([0, `kid-1 is stopped\n\n${WORDS}\n`, '']);

  const json = await cli(['wait', 'kid-1', '--json', '--timeout', '30'], 'lead-1');
  expect(json.code, json.err).toBe(0);
  expect(JSON.parse(json.out)).toMatchObject({ id: 'kid-1', state: 'stopped', result: WORDS });
}, 120_000);

test('a sibling and a stranger still see the state, but get no words and one line on stderr saying so', async () => {
  for (const asker of ['kid-2', 'other-1']) {
    const waited = await cli(['wait', 'kid-1', '--timeout', '30'], asker);
    expect([waited.code, waited.out]).toEqual([0, 'kid-1 is stopped\n']);
    expect(waited.err).toContain('result could not be read');
    expect(waited.out).not.toContain('Fixed the parser');
  }
}, 120_000);

test('a done with no words says so on stderr and prints only the state', async () => {
  const said = await cli(['signal', 'done'], 'kid-3');
  expect(said.code, said.err).toBe(0);
  const waited = await cli(['wait', 'kid-3', '--timeout', '30'], 'lead-1');
  expect([waited.code, waited.out]).toEqual([0, 'kid-3 is stopped\n']);
  expect(waited.err).toContain('reported no result');
}, 120_000);
