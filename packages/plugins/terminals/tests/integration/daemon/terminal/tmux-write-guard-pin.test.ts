import { describe, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

import { GUARD_REFUSED, guardedWriteArguments, type ScreenPin } from '../../../../daemon/lib/tmux/write-guard.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * `WriteGuard.pin` against a REAL tmux: the exact rows the caller read, the cursor and "not in a mode" are compared by
 * tmux in the write itself. The pane draws a composer-shaped frame whose rows hold every character the pattern must
 * escape, then — after one Enter — redraws it with ONE character of its first row changed and the cursor where it was:
 * the same-row edit a pane-and-cursor guard let through (review of PR 3394, finding 1).
 */

const SESSION = 'fy-webterm-Hadi-0a1b2c3d-pin1';
const PANE = `${SESSION}:0.0`;
const FIRST = String.raw`❯ a.b, c}d #e [f] (g)$ ^h\i *k? {l} |m; "n" 'o' %p ~q`;
const SECOND = '  and the words after them';
const EDITED = FIRST.replace('a.b', 'a!b');

async function fixture() {
  const executable = Bun.which('tmux');
  if (executable === null) throw new Error('tmux is required for write guard coverage');
  const home = await mkdtemp(join(tmpdir(), 'fy-pin-guard-'));
  const sink = join(home, 'typed.txt');
  const before = join(home, 'before.txt');
  const after = join(home, 'after.txt');
  await writeFile(before, `history line\n${FIRST}\n${SECOND}`);
  await writeFile(after, `history line\n${EDITED}\n${SECOND}`);
  const tmux = new BunTmuxProcess(executable, join(home, 'tmux.sock'));
  const script = `stty -echo; cat '${before}'; read line; printf '\\033[H\\033[2J'; cat '${after}'; exec cat > '${sink}'`;
  const started = await tmux.execute([
    'new-session',
    '-d',
    '-s',
    SESSION,
    '-x',
    '100',
    '-y',
    '12',
    '-c',
    home,
    `sh -c "${script.replaceAll('"', '\\"')}"`,
  ]);
  if (started.code !== 0) throw new Error(`could not start the pane: ${started.stderr}`);
  const screen = async (): Promise<string> => (await tmux.execute(['capture-pane', '-p', '-t', PANE])).stdout;
  const facts = async () => {
    const read = await tmux.execute([
      'display-message',
      '-p',
      '-t',
      PANE,
      '#{pane_id}|#{pane_pid}|#{pane_current_command}|#{cursor_x}|#{cursor_y}',
    ]);
    const [paneId = '', pid = '', command = '', x = '', y = ''] = read.stdout.trim().split('|');
    return { paneId, pid: Number(pid), command, x: Number(x), y: Number(y) };
  };
  /** A pin of rows 1 and 2 as `first`/`second`, at the cursor tmux reports now (or the one given). */
  const pinOf = async (first: string, cursorColumn?: number): Promise<ScreenPin> => {
    const now = await facts();
    return {
      cursorColumn: cursorColumn ?? now.x,
      cursorRow: now.y,
      rows: [
        { row: 1, text: first },
        { row: 2, text: SECOND },
      ],
    };
  };
  /** One write through the guard. */
  const press = async (key: string, pin: ScreenPin): Promise<string> => {
    const now = await facts();
    const args = guardedWriteArguments(
      now.paneId,
      { panePid: now.pid, command: now.command, cursorRow: now.y, pin },
      `send-keys -t ${now.paneId} ${key}`,
    );
    if (args === undefined) throw new Error('the guard refused to build');
    return (await tmux.execute(args)).stdout;
  };
  const unguarded = async (...args: string[]) => await tmux.execute(args);
  const typed = async (): Promise<string> => await readFile(sink, 'utf8').catch(() => '');
  const done = async () => {
    await tmux.execute(['kill-server']).catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  };
  return { screen, pinOf, press, unguarded, typed, done };
}

describe('the write guard’s pinned screen against the real tmux', () => {
  it('writes only while every pinned row, the cursor and the mode are exactly as read', async () => {
    const { screen, pinOf, press, unguarded, typed, done } = await fixture();
    try {
      await waitFor(async () => (await screen()).includes(SECOND.trim()), 'the first frame to be drawn');
      // Every escaped character matched on its own row, and nothing else on screen stood in for it.
      should(await press('-l A', await pinOf(FIRST))).not.containEql(GUARD_REFUSED);
      // A cursor one column off is not where the caller read it.
      should(await press('-l B', await pinOf(FIRST, 0))).containEql(GUARD_REFUSED);
      // A mode takes keys meant for the program: copy mode refuses the write.
      await unguarded('copy-mode', '-t', PANE);
      should(await press('-l C', await pinOf(FIRST))).containEql(GUARD_REFUSED);
      await unguarded('send-keys', '-t', PANE, '-X', 'cancel');

      await unguarded('send-keys', '-t', PANE, 'Enter');
      await waitFor(async () => (await screen()).includes('a!b'), 'the frame to be redrawn with one character edited');
      // The SAME row, the same cursor: only the row's text changed, and the write that read the old one types nothing.
      should(await press('-l D', await pinOf(FIRST))).containEql(GUARD_REFUSED);
      // The honest write after it is the barrier: whatever a refused one had queued would be in front of it.
      should(await press('-l E', await pinOf(EDITED))).not.containEql(GUARD_REFUSED);
      await unguarded('send-keys', '-t', PANE, 'Enter');
      await waitFor(async () => (await typed()) !== '', 'the barrier to arrive');
      should(await typed()).equal('E\n');
    } finally {
      await done();
    }
  });

  it('builds no write for a row tmux cannot be asked to match', () => {
    const pin = (text: string): ScreenPin => ({ cursorColumn: 1, cursorRow: 1, rows: [{ row: 1, text }] });
    for (const text of ['', '   ', 'a\tb', 'a\u001b[2mb'])
      should(
        guardedWriteArguments('%1', { panePid: 1, command: 'claude', cursorRow: 1, pin: pin(text) }, 'x'),
      ).be.undefined();
  });
});
