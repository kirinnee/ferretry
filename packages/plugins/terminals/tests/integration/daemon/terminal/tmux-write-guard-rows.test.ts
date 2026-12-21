import { describe, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

import { GUARD_REFUSED, guardedWriteArguments } from '../../../../daemon/lib/tmux/write-guard.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * `WriteGuard.onScreenRows` against a REAL tmux: a row must be a WHOLE line of the screen (box sides and blanks aside), found
 * by the write itself. A line that merely STARTS with it (another model whose name extends this one), a line with it in the
 * middle, or a dialog redrawn with a different model between the frame and the write enqueues nothing. Rows may carry the
 * characters tmux's format language owns (a comma in "Yes, switch to"), which `onScreen`'s plain search cannot.
 */

const SESSION = 'fy-webterm-Hadi-0a1b2c3d-rows1';
const PANE = `${SESSION}:0.0`;
const MARK = String.raw`\342\235\257`;
const ROW = '❯ 1. Yes, switch to Sonnet 5.5';

/** The pane draws `first`, waits for a key, then redraws `second` in place and parks reading what is typed. */
async function fixture(first: string, second: string) {
  const executable = Bun.which('tmux');
  if (executable === null) throw new Error('tmux is required for write guard coverage');
  const home = await mkdtemp(join(tmpdir(), 'fy-rows-guard-'));
  const sink = join(home, 'typed.txt');
  const tmux = new BunTmuxProcess(executable, join(home, 'tmux.sock'));
  const draw = (rows: string): string => `printf '${rows.replaceAll('❯', MARK)}\\n'`;
  const script = `${draw(first)}; read line; printf '\\033[H\\033[2J'; ${draw(second)}; stty -echo; exec cat > '${sink}'`;
  const started = await tmux.execute([
    'new-session',
    '-d',
    '-s',
    SESSION,
    '-x',
    '80',
    '-y',
    '24',
    '-c',
    home,
    `sh -c "${script}"`,
  ]);
  if (started.code !== 0) throw new Error(`could not start the pane: ${started.stderr}`);
  const screen = async (): Promise<string> => (await tmux.execute(['capture-pane', '-p', '-t', PANE])).stdout;
  await waitFor(async () => (await screen()).includes('1. Yes'), 'the dialog to be drawn');
  const press = async (key: string, onScreenRows: readonly string[]): Promise<string> => {
    const read = await tmux.execute([
      'display-message',
      '-p',
      '-t',
      PANE,
      '#{pane_id}|#{pane_pid}|#{pane_current_command}|#{cursor_y}',
    ]);
    const [paneId = '', pid = '', command = '', cursorRow = ''] = read.stdout.trim().split('|');
    const args = guardedWriteArguments(
      paneId,
      { panePid: Number(pid), command, cursorRow: Number(cursorRow), onScreenRows },
      `send-keys -t ${paneId} ${key}`,
    );
    if (args === undefined) throw new Error('the guard refused to build');
    return (await tmux.execute(args)).stdout;
  };
  const typed = async (): Promise<string> => await readFile(sink, 'utf8').catch(() => '');
  const done = async () => {
    await tmux.execute(['kill-server']).catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  };
  return { screen, press, typed, done };
}

describe('the write guard’s whole-row check against the real tmux', () => {
  it('should enqueue the key for the exact row, comma and all, and refuse every row that is not the whole line', async () => {
    const { press, typed, done, screen } = await fixture(
      `  ${ROW}\\n    2. No, go back`,
      `  ❯ 1. Yes, switch to Opus 5.5\\n    2. No, go back`,
    );
    try {
      for (const wrong of [
        '❯ 1. Yes, switch to Sonnet 5.',
        '1. Yes, switch to Sonnet 5.5',
        '❯ 1. Yes, switch to Sonnet 5.5 Pro',
        '❯ 1. Yes, switch to Sonnet 5X5',
      ])
        should(await press('-l X', [wrong])).containEql(GUARD_REFUSED);
      should(await press('Enter', [ROW])).not.containEql(GUARD_REFUSED);
      await waitFor(async () => (await screen()).includes('Opus 5.5'), 'the redraw');

      // The same row once ANOTHER model replaced it between the frame and the write: nothing is enqueued.
      should(await press('-l X', [ROW])).containEql(GUARD_REFUSED);
      should(await press('-l Y', [])).not.containEql(GUARD_REFUSED);
      should(await press('Enter', [])).not.containEql(GUARD_REFUSED);
      await waitFor(async () => (await typed()) !== '', 'the barrier to arrive');
      should(await typed()).equal('Y\n');
    } finally {
      await done();
    }
  });

  it('should refuse to build for a blank row or one that is not a single printable line, and carry the format’s own characters as text', () => {
    const base = { panePid: 1, command: 'claude', cursorRow: 0 };
    for (const row of ['', '   ', 'a\nb', 'a\u0000b'])
      should(guardedWriteArguments('%1', { ...base, onScreenRows: [row] }, 'send-keys -t %1 Enter')).equal(undefined);
    const built = guardedWriteArguments('%1', { ...base, onScreenRows: ['a, #{b} (c)'] }, 'send-keys -t %1 Enter');
    should(built?.[4]).containEql('#{C/r:^[[:space:]│|]*a#, ##\\{b\\#} \\(c\\)[[:space:]│|]*$}');
  });
});
