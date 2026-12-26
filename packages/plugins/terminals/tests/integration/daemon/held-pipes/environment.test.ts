import { afterEach, expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { fenced } from '@ferretry/core-ferrets/contract/testing';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { PANE_MANAGER_NAMES } from '../../../../daemon/adapters/tmux/server-launch.ts';
import { heldEnv, heldWorld, Lines, type Held } from '../support/held-fixture.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

const PROBE = `${import.meta.dir}/../fixtures/probe-agent.ts`;
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
async function world(...args: Parameters<typeof heldWorld>) {
  const w = await heldWorld(...args);
  worlds.push(w);
  return w;
}
const probe = (mode: string, ...rest: string[]): [string, ...string[]] => [process.execPath, PROBE, mode, ...rest];
async function envLine(pipe: HeldPipe) {
  const lines = new Lines(pipe);
  await waitFor(() => lines.lines.length === 1, 'the agent described itself');
  return JSON.parse(lines.lines[0] as string) as {
    argv: string[];
    env: Record<string, string>;
    cmdline: string[];
    parent: string[];
  };
}

test('two launches at the same moment, a tmux ferret and a held one, each see only their own variables', async () => {
  const w = await world();
  const tmux = new BunTmuxProcess('tmux', w.socket);
  // The server's own list, as a first launch would read it (a server with no session ends at once, so ask in one client).
  const read = async () =>
    (await tmux.execute(['start-server', ';', 'show-options', '-gv', 'update-environment'])).stdout
      .split(/\s+/u)
      .filter(name => name !== '');
  const before = await read();
  const file = `${w.root}/tmux-ferret-env.txt`;
  const [tmuxFerret, held] = await Promise.all([
    w.deps.launcher.launch({
      ferret: 'other-ferret' as never,
      session: 'fy-other-ferret',
      cwd: fenced(w.root),
      startDirectory: w.root,
      command: ['sh', '-c', `env > ${file}; sleep 30`],
      env: heldEnv({ ONLY_FOR_TMUX_FERRET: 'tmux-secret-1' }),
      names: ['ONLY_FOR_TMUX_FERRET'],
      scrub: ['ONLY_FOR_TMUX_FERRET'],
    }),
    w.pipes.launch(
      w.spec(probe('env'), {
        env: heldEnv({ ONLY_FOR_HELD_FERRET: 'held-secret-2' }),
      }),
    ),
  ]);
  expect(tmuxFerret.ok).toBe(true);
  if (!held.ok) throw new Error(held.error);
  handles.push(held.value);
  const seen = await envLine(held.value);
  expect(seen.env.ONLY_FOR_HELD_FERRET).toBe('held-secret-2');
  expect(seen.env.ONLY_FOR_TMUX_FERRET).toBeUndefined();
  await waitFor(
    async () => (await Bun.file(file).exists()) && (await Bun.file(file).text()).includes('ONLY_FOR'),
    'tmux ferret env',
  );
  const theirs = await Bun.file(file).text();
  expect(theirs).toContain('ONLY_FOR_TMUX_FERRET=tmux-secret-1');
  expect(theirs).not.toContain('ONLY_FOR_HELD_FERRET');
  // The server's list is as before (plus the two manager names a launch keeps), and no value stayed in a session.
  const after = await read();
  expect([...new Set(after)].sort()).toEqual([...new Set([...before, ...PANE_MANAGER_NAMES])].sort());
  const sessionEnv = await tmux.execute(['show-environment', '-g']);
  expect(sessionEnv.stdout).not.toContain('held-secret-2');
  expect(sessionEnv.stdout).not.toContain('tmux-secret-1');
  await tmux.execute(['kill-session', '-t', '=fy-other-ferret']);
});

test('the agent gets no TMUX or TMUX_PANE and no word that names the folder; no command line names it or a value', async () => {
  const w = await world();
  const result = await w.pipes.launch(w.spec(probe('env'), { env: heldEnv({ A_SECRET_VALUE_NAME: 'value-9f3a' }) }));
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  const seen = await envLine(result.value);
  expect(seen.env.A_SECRET_VALUE_NAME).toBe('value-9f3a');
  expect(seen.env.TMUX).toBeUndefined();
  expect(seen.env.TMUX_PANE).toBeUndefined();
  const folder = w.folder(result.value.generation);
  for (const [name, value] of Object.entries(seen.env)) {
    expect(value).not.toContain(result.value.generation);
    expect(value).not.toContain(folder);
    expect(name).not.toContain(result.value.generation);
  }
  const everyCommandLine = [...seen.argv, ...seen.cmdline, ...seen.parent].join(' ');
  expect(everyCommandLine).not.toContain(w.root);
  expect(everyCommandLine).not.toContain(result.value.generation);
  expect(everyCommandLine).not.toContain('value-9f3a');
  // The holder's own command line is exactly `<sh by its full path> ./run`: no word of the script, no folder.
  expect(seen.parent).toEqual([Bun.which('sh') as string, './run']);
  // `cd` exports the folder it left as OLDPWD, and tmux names itself: the agent sees none of that.
  for (const name of ['OLDPWD', 'TMUX', 'TMUX_PANE', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION']) {
    expect(seen.env[name]).toBeUndefined();
  }
});

test('the script file is gone after a good start and after a failed one', async () => {
  const w = await world();
  const good = await w.pipes.launch(w.spec());
  if (!good.ok) throw new Error(good.error);
  handles.push(good.value);
  const goodName = `${w.ferret}/${good.value.generation}`;
  expect(await w.files.hasRun(goodName)).toBe(false);
  expect(await good.value.stop()).toEqual({ ok: true, value: undefined });
  // A start tmux refuses: the daemon removes the file it wrote.
  const refused = w.service({ launcher: { launch: async () => err('failed') } });
  expect(await refused.launch(w.spec())).toEqual({ ok: false, error: 'no-tmux' });
  const current = await w.files.current(w.ferret);
  expect(current).not.toBe(good.value.generation);
  expect(await w.files.hasRun(`${w.ferret}/${current}`)).toBe(false);
  // An agent that cannot start at all: the script removed its own file before it ran anything.
  const missing = await w.pipes.launch(w.spec(['/nonexistent/invented-agent']));
  if (missing.ok) {
    handles.push(missing.value);
    expect(await missing.value.exited).not.toBe(0);
    expect(await w.files.hasRun(`${w.ferret}/${missing.value.generation}`)).toBe(false);
  }
});

test('the agent makes files the way the pane always did: the holder keeps its 077 for itself', async () => {
  const w = await world();
  const tmux = new BunTmuxProcess('tmux', w.socket);
  // What a plain pane of this server has for a mask (the same tmux server, the same ferret environment as the held one).
  const file = `${w.root}/pane-umask.txt`;
  const plain = await w.deps.launcher.launch({
    ferret: 'umask-ferret' as never,
    session: 'fy-umask-ferret',
    cwd: fenced(w.root),
    startDirectory: w.root,
    command: ['sh', '-c', `umask > ${file}; sleep 30`],
    env: heldEnv(),
    names: [],
    scrub: [],
  });
  expect(plain.ok).toBe(true);
  await waitFor(
    async () => (await Bun.file(file).exists()) && (await Bun.file(file).text()).trim() !== '',
    'pane umask',
  );
  const paneMask = Number.parseInt((await Bun.file(file).text()).trim(), 8);
  await tmux.execute(['kill-session', '-t', '=fy-umask-ferret']);
  const made = `${w.root}/made-by-agent.txt`;
  const result = await w.pipes.launch(w.spec(probe('umask', made)));
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  const lines = new Lines(result.value);
  await waitFor(() => lines.lines.length === 1, 'the agent made its file');
  const seen = JSON.parse(lines.lines[0] as string) as { umask: number; mode: number };
  expect(seen.umask).toBe(paneMask);
  expect(seen.mode).toBe(0o666 & ~paneMask);
  expect(seen.mode).not.toBe(0o600);
});

test('names the script itself uses reach the agent unchanged when the ferret has them', async () => {
  const w = await world();
  const names = [
    'WORK',
    'STATUS',
    'GRACE',
    'START',
    'STAT',
    'REST',
    'CHILD',
    'WATCHER',
    'HOLDER',
    'QUIET',
    'EVERY',
    'NOBODY',
    'MAXKB',
    'REASON',
    'SEEN',
    'OUT',
    'NOW',
    'LEFT',
    'OLDMASK',
  ];
  const own = Object.fromEntries(names.map(name => [name, `ferret-value-of-${name}`]));
  const result = await w.pipes.launch(w.spec(probe('env'), { env: heldEnv(own) }));
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  const seen = await envLine(result.value);
  for (const name of names) expect(seen.env[name]).toBe(`ferret-value-of-${name}`);
});
