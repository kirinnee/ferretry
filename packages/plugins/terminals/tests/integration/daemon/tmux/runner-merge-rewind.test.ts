import { describe, expect, it } from 'bun:test';
import { subject } from './runner-world.ts';

/**
 * The merge of a speech-wins rewind and the owner's next words, through the GUARDED runner (review of PR 3394,
 * findings 1–3): the paste and the one Enter are each written only while tmux itself still sees the exact rows the act
 * proved, the cursor at their end, no mode, and the registered Claude executable in the foreground. Each probe changes
 * the pane at the instant before tmux evaluates one of those writes, the way a person's keys or a redraw would.
 */

const BASE = 'please check the build';
const MORE = 'and run the tests too';
const RULE = '─'.repeat(40);

function claudePane(options: { readonly inline?: boolean } = {}) {
  const world = subject();
  world.server.claudeFrame = true;
  world.server.appendPastes = true;
  world.server.inlinePastes = options.inline ?? true;
  world.server.composer = BASE;
  return world;
}

const enters = (world: ReturnType<typeof subject>): number =>
  world.server.calls.filter(call => call[0] === 'send-keys' && call.at(-1) === 'Enter').length;
const pasted = (world: ReturnType<typeof subject>): boolean =>
  world.server.calls.some(call => call[0] === 'paste-buffer' || call[0] === 'fy-pasted');
const isPaste = (write: readonly string[]): boolean => write[0] === 'paste-buffer';
const isEnter = (write: readonly string[]): boolean => write[0] === 'send-keys' && write.at(-1) === 'Enter';

describe('runner: a rewind and the next words go by ONE pinned Enter, or not at all', () => {
  it('pastes after the words, proves the box, presses ONE Enter that sends both', async () => {
    const world = claudePane();
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('submitted');
    expect(world.server.submitted).toEqual([`${BASE}\n${MORE}`]);
    expect(enters(world)).toBe(1);
    // Both writes carried the pin: no mode, the cursor, and each composer row matched on its own row.
    const conditions = world.guards.map(guard => guard[4] ?? '');
    expect(conditions.every(condition => condition.includes('#{==:#{pane_in_mode},0}'))).toBe(true);
    expect(conditions.every(condition => condition.includes('#{C/r:^❯'))).toBe(true);
  });

  it('finding 1: a person’s same-row edit before the PASTE makes tmux refuse it — nothing typed, no Enter', async () => {
    const world = claudePane();
    world.beforeGuard(write => {
      // Same length, same row, same cursor: only the words differ.
      if (isPaste(write)) world.server.composer = 'please check the bolts';
    });
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('absent');
    expect(world.server.composer).toBe('please check the bolts');
    expect(world.server.submitted).toEqual([]);
    expect(enters(world)).toBe(0);
  });

  it('finding 1: a person’s edit of the new line before the ENTER makes tmux refuse it — the person’s text is never sent', async () => {
    const world = claudePane();
    world.beforeGuard(write => {
      if (isEnter(write)) world.server.composer = `${BASE}\nand run the tests tow`;
    });
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('stuck');
    expect(world.server.submitted).toEqual([]);
    expect(world.server.composer).toBe(`${BASE}\nand run the tests tow`);
  });

  it('finding 2: a paste the harness drew as a chip is never taken for the words — no Enter', async () => {
    const world = claudePane({ inline: false });
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('stuck');
    expect(enters(world)).toBe(0);
    expect(world.server.submitted).toEqual([]);
  });

  it('finding 2: a person who swapped our paste for their own chip gets no Enter', async () => {
    const world = claudePane();
    world.beforeGuard(write => {
      if (isPaste(write)) world.server.inlinePastes = false;
    });
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('stuck');
    expect(enters(world)).toBe(0);
  });

  it('finding 2: words that would paste as a chip (long, or several lines) are never merged — nothing typed', async () => {
    for (const words of ['x'.repeat(300), 'first line\nsecond line']) {
      const world = claudePane();
      expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, words)).toBe('absent');
      expect(pasted(world)).toBe(false);
    }
  });

  it('finding 3: copy mode entered before the ENTER makes tmux refuse it', async () => {
    const world = claudePane();
    world.beforeGuard(write => {
      if (isEnter(write)) world.enterMode();
    });
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('stuck');
    expect(world.server.submitted).toEqual([]);
  });

  it('finding 3: a pane already in copy mode types nothing', async () => {
    const world = claudePane();
    world.enterMode();
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('absent');
    expect(world.server.composer).toBe(BASE);
  });

  it('finding 3: another foreground program (a pager) types nothing, at the paste or at the Enter', async () => {
    const already = claudePane();
    already.replace({ command: 'less' });
    expect(await already.runner.appendAndSubmitComposer!(already.handle, BASE, MORE)).toBe('absent');
    expect(pasted(already)).toBe(false);

    const later = claudePane();
    later.beforeGuard(write => {
      if (isEnter(write)) later.replace({ command: 'less' });
    });
    expect(await later.runner.appendAndSubmitComposer!(later.handle, BASE, MORE)).toBe('stuck');
    expect(later.server.submitted).toEqual([]);
  });

  it('finding 3: a head-clipped frame (no rule and prompt above an indented quote of the words) types nothing', async () => {
    const world = claudePane();
    const real = world.server.execute.bind(world.server);
    world.server.execute = async (argv, stdin) =>
      argv[0] === 'capture-pane' && !argv.includes('-S')
        ? { code: 0, stdout: `   \n  > ${BASE}\n${RULE}\n  ? for shortcuts\n`, stderr: '' }
        : await real(argv, stdin);
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('absent');
    expect(pasted(world)).toBe(false);
  });

  it('a frame with no rules (not positively Claude’s composer) or a cursor parked inside the words types nothing', async () => {
    const plain = claudePane();
    plain.server.claudeFrame = false;
    expect(await plain.runner.appendAndSubmitComposer!(plain.handle, BASE, MORE)).toBe('absent');
    const home = claudePane();
    home.server.cursorHome = true;
    expect(await home.runner.appendAndSubmitComposer!(home.handle, BASE, MORE)).toBe('absent');
    expect(pasted(plain) || pasted(home)).toBe(false);
  });

  it('a row whose text also sits higher on the screen cannot be pinned, so nothing is typed', async () => {
    const world = claudePane();
    world.server.transcript = `earlier\n❯ ${BASE}`;
    expect(await world.runner.appendAndSubmitComposer!(world.handle, BASE, MORE)).toBe('absent');
    expect(pasted(world)).toBe(false);
  });
});
