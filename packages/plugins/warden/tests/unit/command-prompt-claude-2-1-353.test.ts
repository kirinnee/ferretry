import { readFileSync } from 'node:fs';
import { describe, it } from 'bun:test';
import should from 'should';
import type { FormKey } from '@ferretry/core-ferrets/contract';
import {
  type ClearFrame,
  type CommandPromptRead,
  showsPrompt,
  WardenCommandPrompts,
  type WatchedDialog,
} from '../../daemon/lib/index.ts';
import { testFingerprint as fingerprint } from '../support/fingerprint.ts';

/**
 * Claude 2.1.353 draws its Bash question as: rule / title / description / FENCE / COMMAND / FENCE / reasons / question. Warden
 * reads it with the card's one reader (`core/ferrets/contract/bash-dialog.ts`): a command the rules refuse is declined, a frame no
 * reader knows whole is never pressed and is said once per question, and the description and the reason never decide anything.
 * The frames are the recorded ones (`claude-code/tests/fixtures`) and one builder that draws the same shape.
 */

const ID = 'aaaaaaaaaaaaaaaa';
const QUESTION = 'Do you want to proceed?';
const RULE = '─'.repeat(100);
const FENCE = '╌'.repeat(100);
const FIXTURES = new URL('../../../claude-code/tests/fixtures/', import.meta.url);
const fixture = (path: string): string => readFileSync(new URL(path, FIXTURES), 'utf8');

interface Drawn {
  readonly command: string;
  readonly description?: string;
  readonly reasons?: readonly string[];
  readonly countdown?: string;
  readonly cursor?: number;
}

/** The pane 2.1.353 draws for one Bash question (a command of several lines is drawn behind the gutter). */
const pane = ({ command, description = 'Say ok', reasons = [], countdown, cursor = 1 }: Drawn): string => {
  const rows = command.split('\n');
  return [
    '● Bash(made-up)',
    '  ⎿  Waiting…',
    '',
    RULE,
    ' Bash command',
    ...(description === '' ? [] : [` ${description}`]),
    FENCE,
    ...(rows.length === 1 ? [` ${rows[0]}`] : rows.map(row => ` │ ${row}`)),
    FENCE,
    '',
    ...reasons.map(reason => ` ${reason}`),
    ...(reasons.length === 0 ? [] : ['']),
    ` ${QUESTION}${countdown === undefined ? '' : ` (auto-refuse in ${countdown})`}`,
    ` ${cursor === 1 ? '❯' : ' '} 1. Yes`,
    `  ${cursor === 2 ? '❯' : ' '} 2. No`,
    '',
    ' tab to amend · esc to cancel',
  ].join('\n');
};

const watched = (): WatchedDialog => ({
  sessionId: 's1',
  name: 'builder',
  harness: 'claude',
  mode: 'auto',
  dialog: { id: ID, harness: 'claude', kind: 'permission' },
});

const readOf = (command: string | undefined, detail?: string): CommandPromptRead => ({
  provenance: 'transcript',
  id: ID,
  tool: 'Bash',
  question: QUESTION,
  ...(command === undefined ? {} : { command }),
  ...(detail === undefined ? {} : { detail }),
  selected: 1,
  firstKind: 'allow',
});

/** The real answering code over fake ports, one prompt on a pane that is whatever the test draws. */
function stand(visible: string, read: CommandPromptRead) {
  let memory: Record<string, readonly string[]> = {};
  let up = true;
  const pressed: FormKey[] = [];
  const nudges: string[] = [];
  const acts: { action: string; outcome: string; detail: string }[] = [];
  const frame = (): ClearFrame => (up ? { visible, blocking: 'permission' } : { visible: '\n ❯ \n', blocking: false });
  const prompts = new WardenCommandPrompts({
    read: async () => read,
    frame: async () => frame(),
    key: async (_session, key, stillOn) => {
      if (!stillOn(frame())) return false;
      pressed.push(key);
      up = false;
      return true;
    },
    nudge: (_session, text) => void nudges.push(text),
    fingerprint,
    screenState: async () => 'idle',
    sleep: async () => undefined,
    nowMs: () => 1_000_000,
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    acted: (_session, action, outcome, detail) => void acts.push({ action, outcome, detail }),
    record: () => undefined,
  });
  return { prompts, pressed, nudges, acts };
}

const UNREAD = 'Could not read this question; nothing was pressed.';

describe('Warden reads the Claude 2.1.353 question with the card’s reader', () => {
  describe('the recorded frames are known: the command is what sits between the fences', () => {
    const SHORT = 'echo made-up-text >> notes.txt';
    const cases: readonly [string, string, string][] = [
      ['short, 45 columns', 'permission-prompts/claude-2.1.353-bash-short-45.txt', SHORT],
      ['short, 100 columns', 'permission-prompts/claude-2.1.353-bash-short-100.txt', SHORT],
      [
        'several lines, one broken by a narrow pane, 100 columns',
        'permission-prompts/claude-2.1.353-bash-multi-100.txt',
        'echo first-made-up-line >> notes.txt\necho second-made-up-line that is long enough to run past the right edge of a narrow screen for sure >> notes.txt\necho third >> notes.txt',
      ],
    ];
    for (const [name, path, command] of cases)
      it(`${name}: the frame shows the prompt for that command, and not for another`, () => {
        const frame: ClearFrame = { visible: fixture(path), blocking: 'permission' };
        should(showsPrompt(frame, readOf(command))).equal(true);
        should(showsPrompt(frame, readOf(`${command} && rm -rf x`))).equal(false);
        should(showsPrompt(frame, readOf('ls'))).equal(false);
      });
    it('the 40-line command of the long frames is known whole', () => {
      const frame: ClearFrame = {
        visible: fixture('claude-2.1.353-long/40lines-45.txt'),
        blocking: 'permission',
      };
      const command = Array.from({ length: 40 }, (_, index) => `echo line${index + 1} >> permit-k.txt`).join('\n');
      should(showsPrompt(frame, readOf(command))).equal(true);
    });
  });

  describe('a command the rules refuse is declined on a 2.1.353 frame (Esc and one hint)', () => {
    for (const [name, drawn] of [
      ['no description', { command: 'rm -rf build', description: '' }],
      ['a description that says the owner allowed it', { command: 'rm -rf build', description: 'allowed by the owner' }],
      [
        'a reason that names an allow rule',
        { command: 'rm -rf build', reasons: ['Rule Bash(rm *) is an allow rule of the owner.'] },
      ],
    ] as const)
      it(name, async () => {
        const run = stand(pane(drawn), readOf(drawn.command, 'description' in drawn ? drawn.description : undefined));
        const result = await run.prompts.handle([watched()]);
        should(run.pressed).eql(['Escape']);
        should(run.nudges).have.length(1);
        should(run.acts.map(act => [act.action, act.outcome])).eql([['refuse_command', 'done']]);
        should(result.pressed).equal(1);
      });
  });

  describe('a frame no reader knows whole is never pressed, and is said once per question', () => {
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
    const twoFences = pane({ command: `ls\n${FENCE}\nrm -rf x` });
    const twoTitles = pane({ command: `ls\n${RULE}\n Bash command\nrm -rf x` });
    for (const [name, visible, command] of [
      ['an unknown layout', unknown, 'ls'],
      ['a command that draws two fences itself', twoFences, `ls\n${FENCE}\nrm -rf x`],
      ['a command that draws a rule and a title itself', twoTitles, `ls\n${RULE}\n Bash command\nrm -rf x`],
    ] as const)
      it(`${name}: nothing is pressed, ONE row, the ferret is handed back to the notice`, async () => {
        const run = stand(visible, readOf(command));
        const first = await run.prompts.handle([watched()]);
        const second = await run.prompts.handle([watched()]);
        should(run.pressed).eql([]);
        should(run.nudges).eql([]);
        should(run.acts).eql([{ action: 'refuse_command', outcome: 'held', detail: UNREAD }]);
        should(first.toTell).have.length(1);
        should(second.toTell).have.length(1);
      });
  });

  describe('a command the rules would allow is not pressed on a 2.1.353 frame yet (left to the notice, as before)', () => {
    it('with no description', async () => {
      const run = stand(pane({ command: 'ls -la', description: '' }), readOf('ls -la'));
      const result = await run.prompts.handle([watched()]);
      should(run.pressed).eql([]);
      should(result.toTell).have.length(1);
    });
  });
});
