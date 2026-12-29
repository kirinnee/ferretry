import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FerretId, KEPT_TOOLS_PREFIX } from '@ferretry/core-ferrets/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { hostRuntimeDirectory, hostUid } from '../../../../daemon/adapters/host/fs.ts';
import { KeptTools } from '../../../../daemon/adapters/terminal/kept-tools.ts';
import { buildTerminals } from '../../../../daemon/index.ts';
import manifest from '../../../../manifest.ts';
import { ALL_ON, fakeFerrets, fakeVault, ferretSummary, ScriptedTmux } from '../../../support/daemon/half.ts';
import { unarmedHostFacts } from '../../../support/daemon/host-facts.ts';

/** What a project's own tools left in memory goes with the ferret (docs/project-tools.md): real folders in a made-up runtime folder. */
const BEFORE = process.env.XDG_RUNTIME_DIR;
let runtime: string;
beforeEach(() => {
  runtime = mkdtempSync(join(tmpdir(), 'fy-kept-tools-'));
});
afterEach(() => {
  if (BEFORE === undefined) delete process.env.XDG_RUNTIME_DIR;
  else process.env.XDG_RUNTIME_DIR = BEFORE;
  rmSync(runtime, { recursive: true, force: true });
});

const folderOf = (ferret: string): string => join(runtime, `${KEPT_TOOLS_PREFIX}${ferret}`);
/** One ferret's folder as the shell part leaves it: a kept result, one whose write was cut off, and the empty file of a load that was. */
function keep(ferret: string, ...more: string[]): string {
  const folder = folderOf(ferret);
  mkdirSync(folder, { mode: 0o700 });
  for (const name of ['%2Fmeadows%2Flantern.16.kept', '%2Fmeadows.8.kept.4711', 'ferretry-load.a1B2c3', ...more])
    writeFileSync(join(folder, name), 'made up', { mode: 0o600 });
  return folder;
}
const states: Record<string, string> = { stopped: 'stopped', idle: 'idle', working: 'working' };
const kept = (): KeptTools =>
  new KeptTools(
    () => runtime,
    async ferret => {
      if (ferret === 'unreadable') throw new Error('cannot be read');
      const state = states[ferret];
      return state === undefined ? undefined : { state };
    },
  );

describe('a ferret that ended takes its kept tools along', () => {
  test('one that stopped, and one that was deleted, whatever is still known of it', async () => {
    const [stopped, deleted] = [keep('stopped'), keep('deleted')];
    await kept().changed({ ferret: 'stopped', state: 'stopped' });
    await kept().changed({ ferret: 'deleted', gone: true });
    expect([existsSync(stopped), existsSync(deleted)]).toEqual([false, false]);
    // With nothing there, as for most ferrets, nothing happens.
    await kept().changed({ ferret: 'stopped', state: 'stopped' });
    expect(readdirSync(runtime)).toEqual([]);
  });

  test('one that works, that started again before the word came, or that cannot be read keeps them', async () => {
    const folders = [keep('working'), keep('idle'), keep('unreadable')];
    await kept().changed({ ferret: 'working', state: 'working' });
    await kept().changed({ ferret: 'working' });
    await kept().changed({ ferret: 'idle', state: 'stopped' });
    await kept().changed({ ferret: 'unreadable', state: 'stopped' });
    expect(folders.map(folder => readdirSync(folder).length)).toEqual([3, 3, 3]);
  });

  test('the look on the timer takes only what a ferret known here to have stopped left', async () => {
    keep('stopped');
    keep('idle');
    // Another daemon's ferret, and folders of other programs, one of them with a name like ours inside.
    keep('of-another-daemon');
    mkdirSync(join(runtime, 'systemd'));
    writeFileSync(join(runtime, 'x.kept'), '');
    await kept().sweep();
    expect(readdirSync(runtime).sort()).toEqual(
      ['idle', 'of-another-daemon'].map(ferret => `${KEPT_TOOLS_PREFIX}${ferret}`).concat('systemd', 'x.kept'),
    );
  });

  test('a computer with no runtime folder has nothing to take', async () => {
    const gone = new KeptTools(
      () => join(runtime, 'not-there'),
      async () => ({ state: 'stopped' }),
    );
    await gone.sweep();
    await gone.changed({ ferret: 'stopped', state: 'stopped' });
    expect(readdirSync(runtime)).toEqual([]);
  });
});

describe('nothing else is ever removed', () => {
  test('a file with another name and a folder inside stay, and their folder with them', async () => {
    const folder = keep('stopped', 'letter.txt');
    mkdirSync(join(folder, 'deep.kept'));
    writeFileSync(join(folder, 'deep.kept', 'x.kept'), '');
    await kept().sweep();
    expect(readdirSync(folder).sort()).toEqual(['deep.kept', 'letter.txt']);
    expect(existsSync(join(folder, 'deep.kept', 'x.kept'))).toBe(true);
  });

  test('a link in the folder’s place is not followed, and a link inside goes without what it points at', async () => {
    const elsewhere = join(runtime, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'y.kept'), '');
    symlinkSync(elsewhere, folderOf('stopped'));
    await kept().sweep();
    expect(readdirSync(elsewhere)).toEqual(['y.kept']);
    rmSync(folderOf('stopped'));
    symlinkSync(join(elsewhere, 'y.kept'), join(keep('stopped'), 'link.kept'));
    await kept().sweep();
    expect(existsSync(folderOf('stopped'))).toBe(false);
    expect(readdirSync(elsewhere)).toEqual(['y.kept']);
  });

  test('an id that is no plain name reaches no folder', async () => {
    mkdirSync(folderOf('a'));
    const outside = join(runtime, 'b');
    mkdirSync(outside);
    writeFileSync(join(outside, 'z.kept'), '');
    for (const ferret of ['a/../b', '', '..']) await kept().changed({ ferret, gone: true });
    expect(readdirSync(outside)).toEqual(['z.kept']);
  });
});

test('the runtime folder is the one the daemon was given, else the login’s own', () => {
  process.env.XDG_RUNTIME_DIR = runtime;
  expect(hostRuntimeDirectory()).toBe(runtime);
  delete process.env.XDG_RUNTIME_DIR;
  expect(hostRuntimeDirectory()).toBe(`/run/user/${String(hostUid)}`);
});

test('the daemon does it on the word of a stop and of a delete, and on its timer', async () => {
  process.env.XDG_RUNTIME_DIR = runtime;
  let half: ReturnType<typeof buildTerminals> | undefined;
  const stopped = { ...ferretSummary('stopped' as FerretId), state: 'stopped' as const };
  const host = await testHost({
    hostFacts: unarmedHostFacts,
    plugins: [
      implementDaemon(manifest, {
        build: ctx => {
          half = buildTerminals(ctx, {
            realPath: async path => path,
            tmux: new ScriptedTmux(),
            socketPath: '/fixture/state/terminals/tmux.sock',
          });
          return half;
        },
      }),
    ],
    fakes: { ferrets: fakeFerrets([ferretSummary(), stopped]), vault: fakeVault([]) },
    uses: { agentControl: ALL_ON },
    gate: new StandInAdmission(() => ownerStanding()),
    spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
  });
  const word = half?.subscribers['ferrets.changed'];
  if (word === undefined) throw new Error('Terminals was not built');

  keep('stopped');
  await word({ ferret: 'stopped', state: 'stopped' });
  expect(readdirSync(runtime)).toEqual([]);
  keep('deleted');
  await word({ ferret: 'deleted', gone: true });
  expect(readdirSync(runtime)).toEqual([]);
  keep('stopped');
  await host.runJob('terminals-kept-tools');
  expect(readdirSync(runtime)).toEqual([]);
  await host.stop();
});
