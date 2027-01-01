import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runs } from '../../../plugins/remotes/tests/support/real-command-worker.ts';
import { LEAD, STRANGER, workerComputer, type WorkerComputer } from './support/worker-computer.ts';
import { workerTerminals } from './support/worker-terminals.ts';

/**
 * LIVE TERMINALS ON A WORKER COMPUTER, WHOLE (`support/worker-computer.ts`): the ferret's `fy`, a real pane here whose only program is the line, and
 * a real shell there. How they end is `worker-terminals-end-real-daemon.test.ts`.
 */
setDefaultTimeout(120_000);

let it: WorkerComputer;
let on: ReturnType<typeof workerTerminals>;

beforeAll(async () => {
  it = await workerComputer();
  on = workerTerminals(it);
});
afterAll(async () => {
  await on?.dispose();
});

describe('a live terminal on a worker computer', () => {
  test('under a yes for commands alone there is none, and the owner can not be asked for a value in one', async () => {
    await it.ask();
    await it.sayYes(it.passkey, ['run']);
    const refused = await on.open('early');
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining('covers no terminals')]);
    expect(on.tmux('list-sessions')).toBe('');
    await on.end();
  });

  test('a shell there, in a pane here that holds no shell: typed, shown, resized, by the ferret’s own tools', async () => {
    await on.yes();
    const opened = await on.open('build');
    expect([opened.code, opened.err]).toEqual([0, '']);
    await on.shows('build', /office-box, as the user \S+\. Everything typed here runs there\./u);
    await on.type('build', 'cd; echo "in $HOME" term=$TERM; echo $$ > shell');
    await on.shows('build', new RegExp(`in ${it.root} term=screen-256color`, 'u'));
    expect((await on.fy('terminal', 'read', 'build')).out).toContain(`in ${it.root} term=screen-256color`);
    expect(runs(await it.pidIn('shell'))).toBe(true);
    // The pane runs the line and nothing else, and no word stands in what everybody may read of it.
    const [pane] = on.tmux('list-panes', '-a', '-F', '#{pane_start_command}').split('\n');
    expect(pane).toContain('remote terminal-line');
    expect(pane).not.toMatch(/[a-f0-9]{64}/u);
    expect(readdirSync(join(it.daemon.home, 'state/worker-access/pane-words'))).toEqual([]);
    expect((await on.open('build')).err).toContain('already has a terminal named build');
    expect((await on.open('other', STRANGER)).code).toBe(1);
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
    const before = on.tmux('list-buffers');
    await on.type('build', `printf '\\033]2;evil title\\007\\033]52;c;ZXZpbA==\\007\\033[c'; echo; echo drawn`);
    await on.shows('build', /\ndrawn/u);
    expect(on.tmux('list-buffers')).toBe(before);
    expect(JSON.parse((await on.fy('terminal', 'list', '--json')).out || '{}')).not.toMatchObject({
      title: 'evil title',
    });
  });

  test('a second window in it, opened by a person with their own tmux, is no shell of this computer', async () => {
    const session = on.tmux('list-sessions', '-F', '#{session_name}').trim();
    on.tmux('new-window', '-t', session);
    on.tmux('split-window', '-t', session);
    await it.until(
      'they ended',
      () => on.tmux('list-panes', '-s', '-t', session).trim().split('\n').length === 1,
      10_000,
    );
  });
});
