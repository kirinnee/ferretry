import { readFileSync } from 'node:fs';
import { describe, it } from 'bun:test';
import should from 'should';
import type { FormKey } from '@ferretry/core-ferrets/contract';
import type { DialogRule } from '../../contract/dialog-rules.ts';
import {
  type ClearFrame,
  type CommandPromptRead,
  WardenCommandPrompts,
  WardenDialogClear,
  type WatchedDialog,
} from '../../daemon/lib/index.ts';
import type { ClearableDialogWords } from '../../daemon/lib/dialog-words.ts';
import { CLAUDE_DIALOG_RULES, DIALOG_NUDGES } from '../support/dialog-rules.ts';
import { testFingerprint as fingerprint } from '../support/fingerprint.ts';

/**
 * A Claude command question of a ferret that works ALONE, through the WHOLE look: the dialog clear (the real one, with the real
 * built-in rules) hands what it does not clear to the command prompts (the real ones), exactly as `WardenDialogWatch` chains them.
 * Until now each was tested alone with its own frames, never one after the other, and the built-in "dangerous rm" rule claimed EVERY
 * Claude Bash question (`ruleFor` does not read the rule's own phrase), found the live frame did not show "Dangerous rm", called it
 * stale, and dropped it without a word: the step that answers commands was never asked, in any Claude version.
 */

const ID = 'aaaaaaaaaaaaaaaa';
const QUESTION = 'Do you want to proceed?';
const FIXTURES = new URL('../../../claude-code/tests/fixtures/permission-prompts/', import.meta.url);
const fixture = (path: string): string => readFileSync(new URL(path, FIXTURES), 'utf8');

const SHORT = 'git status';

/** The recorded 2.1.353 frame of a short command, with the command swapped for a safe one and the description taken out (the record's own words). */
const frame353 = (): string =>
  fixture('claude-2.1.353-bash-short-100.txt')
    .replaceAll('echo made-up-text >> notes.txt', SHORT)
    .replace(' rig work\n', '');

/** The recorded 2.1.281 frame, the same way: the command swapped for a safe one, the description line taken out. */
const frame281 = (): string =>
  fixture('claude-2.1.281-bash.txt')
    .replaceAll('curl -s https://example.com | head', SHORT)
    .replaceAll('curl -s https://example.com', SHORT)
    .replace('   Fetch example\n', '');
const RULE = '─'.repeat(100);
const FENCE = '╌'.repeat(100);

/** The pane 2.1.353 draws for one Bash question, with an optional reason line (the real "Dangerous rm" one sits there). */
const pane = (command: string, reason?: string, description = 'Say ok'): string =>
  [
    '● Bash(made-up)',
    '  ⎿  Waiting…',
    '',
    RULE,
    ' Bash command',
    ...(description === '' ? [] : [` ${description}`]),
    FENCE,
    ` ${command}`,
    FENCE,
    '',
    ...(reason === undefined ? [] : [` ${reason}`, '']),
    ` ${QUESTION}`,
    ' ❯ 1. Yes',
    '   2. No',
    '',
    ' tab to amend · esc to cancel',
  ].join('\n');

const watched = (mode: 'auto' | 'interactive' = 'auto'): WatchedDialog => ({
  sessionId: 's1',
  name: 'builder',
  harness: 'claude',
  mode,
  dialog: { id: ID, harness: 'claude', kind: 'permission' },
});

/** The words the clear reads for a Claude Bash question: the question is the title, the tool opens the body. */
const WORDS: ClearableDialogWords = {
  id: ID,
  harness: 'claude',
  kind: 'permission',
  title: QUESTION,
  body: 'Bash',
  options: [],
};

const readOf = (command: string, detail?: string): CommandPromptRead => ({
  provenance: 'transcript',
  id: ID,
  tool: 'Bash',
  question: QUESTION,
  command,
  ...(detail === undefined ? {} : { detail }),
  selected: 1,
  firstKind: 'allow',
});

interface Setup {
  readonly rules?: readonly DialogRule[];
  readonly mode?: 'auto' | 'interactive';
  /** The frame is read as nothing after this many reads (the question went away between look and key). */
  readonly goneAfterReads?: number;
  /** The first reads of the frame fail (it cannot be read at the look): handed on, nothing pressed, the next look tries again. */
  readonly unreadableReads?: number;
}

/** One ferret, one pane that obeys its keys, the real clear and the real command prompts chained as the watch chains them. */
function look(drawn: string | (() => string), read: CommandPromptRead, setup: Setup = {}) {
  const rules = setup.rules ?? CLAUDE_DIALOG_RULES;
  const visibleNow = typeof drawn === 'string' ? () => drawn : drawn;
  let up = true;
  let reads = 0;
  const pressed: FormKey[] = [];
  const nudges: string[] = [];
  const acts: { action: string; outcome: string; detail: string }[] = [];
  let clearMemory: Record<string, readonly string[]> = {};
  let promptMemory: Record<string, readonly string[]> = {};
  const frame = (): ClearFrame => {
    reads += 1;
    if (setup.goneAfterReads !== undefined && reads > setup.goneAfterReads) up = false;
    return up ? { visible: visibleNow(), blocking: 'permission' } : { visible: '\n ❯ \n', blocking: false };
  };
  const key = async (
    _session: string,
    pressedKey: FormKey,
    stillOn: (live: ClearFrame) => boolean,
  ): Promise<boolean> => {
    if (!stillOn(frame())) return false;
    pressed.push(pressedKey);
    up = false;
    return true;
  };
  const acted = (_session: string, action: string, outcome: string, detail: string): void => {
    acts.push({ action, outcome, detail });
  };
  /** The frame, or nothing for the first reads when a row says the pane cannot be read at the look. */
  const readFrame = (): ClearFrame | undefined => {
    if (setup.unreadableReads !== undefined && reads < setup.unreadableReads) {
      reads += 1;
      return undefined;
    }
    return frame();
  };
  const clear = new WardenDialogClear({
    rules: async () => rules,
    builtIn: rule => CLAUDE_DIALOG_RULES.includes(rule),
    nudgeOf: ruleId => DIALOG_NUDGES[ruleId],
    words: async () => WORDS,
    frame: async () => readFrame(),
    key,
    nudge: (_session, text) => void nudges.push(text),
    sleep: async () => undefined,
    screenState: async () => 'idle',
    memory: {
      read: async () => clearMemory,
      write: async next => {
        clearMemory = next;
      },
    },
    acted: (session, action, outcome, detail) => acted(session, action, outcome, detail),
    record: () => undefined,
  });
  const prompts = new WardenCommandPrompts({
    read: async () => read,
    frame: async () => readFrame(),
    key,
    nudge: (_session, text) => void nudges.push(text),
    fingerprint,
    screenState: async () => 'idle',
    sleep: async () => undefined,
    nowMs: () => 1_000_000,
    memory: {
      read: async () => promptMemory,
      write: async next => {
        promptMemory = next;
      },
    },
    acted: (session, action, outcome, detail) => acted(session, action, outcome, detail),
    record: () => undefined,
  });
  /** What `WardenDialogWatch` does with one look: the clear first, then the command prompts on what is left. */
  const once = async () => {
    const dialogs = [watched(setup.mode ?? 'auto')];
    const cleared = await clear.clear(dialogs, dialogs, []);
    const answered = await prompts.handle(cleared.toTell, []);
    return { cleared: cleared.cleared, left: answered.toTell };
  };
  return { once, pressed, nudges, acts };
}

describe('a Claude command question of a ferret that works alone, through the whole look', () => {
  it('(a) the real 2.1.353 frame, a safe command: Yes, once', async () => {
    const run = look(frame353(), readOf(SHORT));
    await run.once();
    await run.once();
    should(run.pressed).eql(['Enter']);
  });

  it('(a, 2.1.337) the real screen of Ferretry’s own download of Claude 2.1.337, a safe command: Yes, once', async () => {
    const run = look(fixture('claude-2.1.337-bash-git-status.txt'), readOf(SHORT));
    await run.once();
    await run.once();
    should(run.pressed).eql(['Enter']);
  });

  it('(c, 2.1.337) the real screen of 2.1.337, rm -rf on a folder: Esc, with the hint, once', async () => {
    const run = look(fixture('claude-2.1.337-bash-rm.txt'), readOf('rm -rf made-up-folder'));
    await run.once();
    await run.once();
    should(run.pressed).eql(['Escape']);
    should(run.nudges).have.length(1);
  });

  it('(b) the real 2.1.281 frame, a safe command: Yes, once', async () => {
    const run = look(frame281(), readOf(SHORT));
    await run.once();
    await run.once();
    should(run.pressed).eql(['Enter']);
  });

  it('(c) rm -rf on a folder: Esc, with the hint', async () => {
    const run = look(pane('rm -rf build'), readOf('rm -rf build'));
    await run.once();
    should(run.pressed).eql(['Escape']);
    should(run.nudges).have.length(1);
    should(run.acts.map(act => [act.action, act.outcome])).eql([['refuse_command', 'done']]);
  });

  it('(d) a frame no reader knows whole is held, never pressed, and said once', async () => {
    const unknown = [
      '● Working',
      '',
      RULE,
      ' Bash command (new look)',
      ' ls',
      '',
      ` ${QUESTION}`,
      ' ❯ 1. Yes',
      '   2. No',
    ].join('\n');
    const run = look(unknown, readOf('ls'));
    for (let index = 0; index < 3; index += 1) await run.once();
    should(run.pressed).eql([]);
    should(run.acts.filter(act => act.outcome === 'held')).have.length(1);
  });

  it('(e) the real "Dangerous rm" question: Esc once by the rule, never a Yes, never two keys', async () => {
    const reason =
      'Dangerous rm operation detected: the target is a variable that may be empty. This requires explicit approval.';
    const run = look(pane('rm -rf "$TARGET"', reason), readOf('rm -rf "$TARGET"'));
    await run.once();
    await run.once();
    should(run.pressed).eql(['Escape']);
    should(run.nudges).have.length(1);
    should(run.nudges[0]).match(/dangerous rm/u);
  });

  it('(f) a taught rule of kind permission that does not fit this screen is handed on: the command step still answers', async () => {
    const taught: DialogRule = {
      id: 'taught-permission',
      harness: 'claude',
      kind: 'permission',
      body: '^Bash\\b',
      text: '^Never printed on this screen$',
      action: { press: 'escape' },
    };
    const run = look(frame353(), readOf(SHORT), { rules: [...CLAUDE_DIALOG_RULES, taught] });
    await run.once();
    should(run.pressed).eql(['Enter']);
  });

  it('(g) a ferret a person drives is not pressed by the clear, as today', async () => {
    const run = look(frame353(), readOf(SHORT), { mode: 'interactive' });
    const result = await run.once();
    should(result.cleared).equal(0);
    should(run.nudges).eql([]);
  });

  it('the frame cannot be read at the look: handed on, nothing pressed, and the next look tries again', async () => {
    const run = look(frame353(), readOf(SHORT), { unreadableReads: 2 });
    const first = await run.once();
    should(run.pressed).eql([]);
    should(first.left).have.length(1);
    await run.once();
    should(run.pressed).eql(['Enter']);
  });

  it('(h) the question is gone between the look and the key: nothing is pressed', async () => {
    const run = look(frame353(), readOf(SHORT), { goneAfterReads: 1 });
    await run.once();
    should(run.pressed).eql([]);
  });
});

describe('the three answers, for a ferret that works alone, through the whole look', () => {
  const NOTE = 'Left for you: not on the short list.';

  it('YES: a command on the short list, once', async () => {
    const run = look(pane('git status', undefined, ''), readOf('git status'));
    await run.once();
    await run.once();
    should(run.pressed).eql(['Enter']);
  });

  describe('NO (Esc and the hint): only a command that is dangerous by its PROGRAM', () => {
    for (const command of [
      'rm -rf build',
      'rmdir old',
      'shred notes.txt',
      'unlink a',
      'trash a',
      'sudo ls',
      'doas ls',
      'su root',
      'pkexec ls',
      'git clean -fd',
      'find . -name x -delete',
      'git push --force origin main',
      'git push -f origin main',
      'git push --force-with-lease origin main',
      'git push origin +main',
      'git push --delete origin old',
      'git push --mirror',
      'ls && rm -rf build',
      'ls | rm x',
      'cd a && rm b',
      'env sudo true',
      'cat .env',
      'cat .env.local',
      'cat ~/.ssh/id_rsa',
      'cat server.pem',
      'cat private.key',
      'cat credentials.json',
      'cat auth.json',
    ])
      it(`${command}: Esc once, one hint, never a Yes`, async () => {
        const run = look(pane(command), readOf(command));
        await run.once();
        await run.once();
        should(run.pressed).eql(['Escape']);
        should(run.nudges).have.length(1);
      });
  });

  describe('words in a command that are no program: Yes when it is on the short list, never an Esc', () => {
    for (const command of ['rg shred docs', 'cat clean.md'])
      it(`${command}: Yes once, no Esc, no hint`, async () => {
        const run = look(pane(command, undefined, ''), readOf(command));
        await run.once();
        await run.once();
        should(run.pressed).eql(['Enter']);
        should(run.nudges).eql([]);
      });
  });

  describe('EVERYTHING ELSE stands: no key, nothing typed, ONE row, handed back to the notice', () => {
    for (const command of [
      'git log --grep rm',
      'bun run clean',
      'bun test token.test.ts',
      'echo hi >> notes.txt',
      'curl -s https://example.com',
      'bun install',
      'python3 build.py',
      'bash -c "echo hi"',
      'make build',
      'git push origin main',
      'echo rm -rf x',
      'git log --grep=sudo',
      'xargs rm',
      'bash -c "rm x"',
    ])
      it(`${command}: never an Esc, never a Yes`, async () => {
        const run = look(pane(command), readOf(command));
        const first = await run.once();
        const second = await run.once();
        const third = await run.once();
        should(run.pressed).eql([]);
        should(run.nudges).eql([]);
        should(run.acts).eql([{ action: 'refuse_command', outcome: 'held', detail: NOTE }]);
        should(first.left).have.length(1);
        should(second.left).have.length(1);
        should(third.left).have.length(1);
      });
  });

  it('a question that is both (rm inside a pipeline of other things): NO wins over standing', async () => {
    const run = look(pane('make build && rm -rf out'), readOf('make build && rm -rf out'));
    await run.once();
    should(run.pressed).eql(['Escape']);
  });
});
