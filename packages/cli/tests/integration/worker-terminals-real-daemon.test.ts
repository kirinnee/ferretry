import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runs } from '../../../plugins/remotes/tests/support/real-command-worker.ts';
import { LEAD, STRANGER, WORKER, workerComputer, type WorkerComputer } from './support/worker-computer.ts';

/**
 * LIVE TERMINALS ON A WORKER COMPUTER, WHOLE (`support/worker-computer.ts`): the ferret's `fy`, a real pane here whose only program is the line, and
 * a real shell there.
 */
setDefaultTimeout(120_000);

let it: WorkerComputer;
const BOTH = ['run', 'terminal'];
const fy = async (...words: string[]) => await it.daemon.fy(LEAD, words);
const open = async (name: string, ferret = LEAD) =>
  await it.daemon.fy(ferret, ['remote', 'terminal', 'office-box', '--name', name]);
const read = async (name: string) => (await fy('terminal', 'read', name)).out;
/** What stands on the screen of every pane, read from tmux itself: the ferret's own reading is a row of its own. */
const screens = (): string =>
  tmux('list-panes', '-a', '-F', '#{pane_id}')
    .split('\n')
    .filter(each => each !== '')
    .map(pane => tmux('capture-pane', '-p', '-J', '-t', pane))
    .join('\n');
const shows = async (name: string, what: RegExp): Promise<void> => {
  let last = '';
  await it
    .until(
      `${what} in ${name}`,
      async () => {
        last = screens();
        return what.test(last);
      },
      20_000,
    )
    .catch((error: unknown) => {
      throw new Error(`${String(error)}\n--- it shows ---\n${last}`);
    });
};
const type = async (name: string, line: string) => await fy('terminal', 'send', name, line, '--key', 'enter');
const tmux = (...words: string[]) =>
  spawnSync('tmux', ['-S', join(it.daemon.home, 'state/terminals/tmux.sock'), ...words], { encoding: 'utf8' }).stdout;
const yes = async (allows: readonly string[] = BOTH) => {
  await it.ask();
  expect(await it.sayYes(it.passkey, allows)).toMatchObject({ kind: 'allowed' });
};
const end = async () => await it.person('DELETE', `/v1/worker-access/grants/${WORKER}/${LEAD}`);

beforeAll(async () => {
  it = await workerComputer();
});
afterAll(async () => {
  for (const line of tmux('list-sessions', '-F', '#{session_name}').split('\n'))
    if (line !== '') tmux('kill-session', '-t', line);
  await it?.dispose();
});

describe('a live terminal on a worker computer', () => {
  test('under a yes for commands alone there is none, and the owner can not be asked for a value in one', async () => {
    await it.ask();
    await it.sayYes(it.passkey, ['run']);
    const refused = await open('early');
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining('covers no terminals')]);
    expect(tmux('list-sessions')).toBe('');
    await end();
  });

  test('a shell there, in a pane here that holds no shell: typed, shown, resized, by the ferret’s own tools', async () => {
    await yes();
    const opened = await open('build');
    expect([opened.code, opened.err]).toEqual([0, '']);
    await shows('build', /office-box, as the user \S+\. Everything typed here runs there\./u);
    await type('build', 'cd; echo "in $HOME" term=$TERM; echo $$ > shell');
    await shows('build', new RegExp(`in ${it.root} term=screen-256color`, 'u'));
    expect(await read('build')).toContain(`in ${it.root} term=screen-256color`);
    expect(runs(await it.pidIn('shell'))).toBe(true);
    // The pane runs the line and nothing else, and no word stands in what everybody may read of it.
    const [pane] = tmux('list-panes', '-a', '-F', '#{pane_start_command}').split('\n');
    expect(pane).toContain('remote terminal-line');
    expect(pane).not.toMatch(/[a-f0-9]{64}/u);
    expect(readdirSync(join(it.daemon.home, 'state/worker-access/pane-words'))).toEqual([]);
    expect((await open('build')).err).toContain('already has a terminal named build');
    expect((await open('other', STRANGER)).code).toBe(1);
  });

  test('its title always says where it stands, whatever it is called later', async () => {
    const list = async () =>
      JSON.parse((await it.daemon.call('GET', `/v1/ferrets/${LEAD}/terminals`)).text).terminals as {
        id: string;
        title: string;
      }[];
    const [terminal] = await list();
    expect(terminal?.title).toBe('build, on office-box');
    await it.daemon.call('PATCH', `/v1/ferrets/${LEAD}/terminals/${terminal?.id}`, { title: 'my own shell' });
    expect((await list())[0]?.title).toBe('my own shell, on office-box');
  });

  test('what comes from there changes no title and no clipboard here', async () => {
    const before = tmux('list-buffers');
    await type('build', `printf '\\033]2;evil title\\007\\033]52;c;ZXZpbA==\\007\\033[c'; echo; echo drawn`);
    await shows('build', /\ndrawn/u);
    expect(tmux('list-buffers')).toBe(before);
    expect(JSON.parse((await fy('terminal', 'list', '--json')).out || '{}')).not.toMatchObject({ title: 'evil title' });
  });

  test('a second window in it, opened by a person with their own tmux, is no shell of this computer', async () => {
    const session = tmux('list-sessions', '-F', '#{session_name}').trim();
    tmux('new-window', '-t', session);
    tmux('split-window', '-t', session);
    await it.until('they ended', () => tmux('list-panes', '-s', '-t', session).trim().split('\n').length === 1, 10_000);
  });

  test('End takes the shell and what it started in the background; the pane says so and holds no shell', async () => {
    await type('build', 'setsid sleep 300 & echo $! > job');
    const [shell, job] = [await it.pidIn('shell'), await it.pidIn('job')];
    await end();
    await it.until('both are gone', () => !runs(shell) && !runs(job), 10_000);
    await shows('build', /The owner ended it\. The terminal on office-box was ended\./u);
    // What is typed now goes nowhere; a key closes the pane, once the second is over in which late typing is no such key.
    await it.until(
      'the pane is gone',
      async () => {
        await type('build', 'echo still-here > after');
        return !(await fy('terminal', 'list')).out.includes('build');
      },
      20_000,
    );
    for (const place of [it.root, it.daemon.home]) expect(existsSync(join(place, 'after'))).toBe(false);
  });

  test('closed here, it ends there; the list holds the terminal and not one typed word', async () => {
    await yes();
    await open('second');
    await shows('second', /runs there\./u);
    await type('second', 'echo $$ > second-shell; echo typed-and-not-kept');
    const shell = await it.pidIn('second-shell');
    await fy('terminal', 'close', 'second');
    await it.until('it is gone', () => !runs(shell), 10_000);
    const list = JSON.stringify(await it.person('GET', `/v1/worker-access/workers/${WORKER}/commands`));
    expect(list).toContain('"terminal":"second"');
    expect(list).not.toContain('typed-and-not-kept');
  });

  test('the worker is killed hard: its shell ends, and the pane here says that the link is lost', async () => {
    await open('third');
    await shows('third', /runs there\./u);
    await type('third', 'echo $$ > third-shell');
    const shell = await it.pidIn('third-shell');
    it.worker.kill('SIGKILL');
    await it.until('it is gone', () => !runs(shell), 15_000);
    await shows('third', /The link to office-box was lost/u);
  });
});
