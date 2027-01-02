import { describe, expect, test } from 'bun:test';
import {
  COMPACTION_FOLDER_PLACEHOLDER,
  COMPACTION_KEEP_LINES,
  COMPACTION_REABSORB_LINES,
  COMPACTION_SESSION_PLACEHOLDER,
  FERRET_SESSIONS_FOLDER,
  ferretSessionFolderOf,
  ferretTurnFile,
} from '@ferretry/core-ferrets/contract';
import { codexCompactPrompt } from '../../daemon/lib/compact-prompt.ts';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { tomlString } from '../../daemon/lib/toml.ts';

const SESSION = 'mwk9aqzd-bd4e1844';
const CODEX_COMPACT_PROMPT = codexCompactPrompt(SESSION);
/** The folder the text names when a launch handed none: a plain stand-in for the home. */
const FOLDER = `<your Ferretry home>/${FERRET_SESSIONS_FOLDER}/${SESSION}`;

describe('the Codex compaction prompt', () => {
  test('still asks for the summary, because the setting replaces Codex’s own summary prompt', () => {
    expect(CODEX_COMPACT_PROMPT.split('\n')[0]).toContain('handoff summary');
  });

  test('carries the one keep text and the one re-read text Claude gets, with the ferret’s own session id filled in', () => {
    for (const line of COMPACTION_KEEP_LINES) expect(CODEX_COMPACT_PROMPT).toContain(line);
    for (const line of COMPACTION_REABSORB_LINES)
      expect(CODEX_COMPACT_PROMPT).toContain(
        line.replaceAll(COMPACTION_FOLDER_PLACEHOLDER, FOLDER).replaceAll(COMPACTION_SESSION_PLACEHOLDER, SESSION),
      );
    expect(CODEX_COMPACT_PROMPT).not.toContain(COMPACTION_SESSION_PLACEHOLDER);
    expect(CODEX_COMPACT_PROMPT).not.toContain(COMPACTION_FOLDER_PLACEHOLDER);
  });

  test('the prompt a Codex ferret gets holds its id and no $FY_ text', () => {
    expect(CODEX_COMPACT_PROMPT).toContain(`This is session ${SESSION}.`);
    expect(CODEX_COMPACT_PROMPT).toContain(`${FOLDER}/${ferretTurnFile(1)}`);
    expect(CODEX_COMPACT_PROMPT).not.toContain('fy logs');
    expect(CODEX_COMPACT_PROMPT).not.toContain('$FY_');
    expect(codexCompactPrompt('other-id')).not.toContain(SESSION);
  });

  test('names the ferret’s own session folder from the launch’s readable folders, and says so when a launch has none', () => {
    const readable = ['/h/state/ferrets/sessions/f1/turns', '/h/state/ferrets/sessions/f1/channel'];
    expect(ferretSessionFolderOf(readable)).toBe('/h/state/ferrets/sessions/f1');
    expect(ferretSessionFolderOf(undefined)).toBeUndefined();
    expect(ferretSessionFolderOf(['/elsewhere'])).toBeUndefined();
    const prompt = codexCompactPrompt(SESSION, undefined, ferretSessionFolderOf(readable));
    expect(prompt).toContain(`/h/state/ferrets/sessions/f1/${ferretTurnFile(1)}`);
    expect(prompt).not.toContain(COMPACTION_FOLDER_PLACEHOLDER);
    expect(prompt).not.toContain('fy logs');
  });

  test('says each thing once', () => {
    const lines = CODEX_COMPACT_PROMPT.split('\n');
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe('the Codex launch argv names the file of the compaction prompt', () => {
  test('as a TOML string, after an empty text that takes any other layer’s own prompt away', () => {
    const argv = buildCodexLaunchArgv({ executable: 'codex', compactPromptFile: '/h/a "b"/p.md' });
    expect(argv).toEqual([
      ...['codex', '-c', 'compact_prompt=""'],
      ...['-c', `experimental_compact_prompt_file=${tomlString('/h/a "b"/p.md')}`],
    ]);
  });

  test('before the launch’s own flags, and next to the trigger', () => {
    const argv = buildCodexLaunchArgv({
      executable: 'codex',
      compactAt: 1000,
      compactPromptFile: '/p',
      harnessFlags: ['--sandbox=workspace-write'],
    });
    expect(argv).toEqual([
      'codex',
      '-c',
      'model_auto_compact_token_limit=1000',
      '-c',
      'compact_prompt=""',
      '-c',
      'experimental_compact_prompt_file="/p"',
      '--sandbox=workspace-write',
    ]);
  });

  test('is absent when none is given', () => {
    expect(buildCodexLaunchArgv({ executable: 'codex' })).toEqual(['codex']);
  });
});

/** The prompt's two tails with one plugin's lines in them (Board's). */
const BASE_KEEP =
  'When you summarise this conversation, keep: your assignment and how far you are; your task id and its status (now, done so far, next); every message you still owe a reply to and who sent it; and the branch and PR links you own. After the compaction you will be told to read the assignment, the task and the owed messages again, so the summary must name where each one is.';
const BASE_REABSORB = [
  `You were just compacted, so part of your earlier context is gone. This is session ${SESSION}.`,
  'Before you continue, take back in everything you still owe:',
  `1. Your assignment: read the file \`${FOLDER}/${ferretTurnFile(1)}\` if it is there (it is your first turn and names what to do) and follow it.`,
  '2. Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
  `3. Messages you still owe a reply to: \`fy transcript ${SESSION} --tail\`, then answer with \`fy reply <id> <text>\`.`,
  'Then carry on with your next step. Do not ask the owner for what you have just read.',
].join('\n');

const BOARD_ADDS = {
  reabsorb:
    'Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
  keep: 'your task id and its status (now, done so far, next)',
  reread: 'the task',
};

const squash = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

describe('the Codex compaction prompt, with the work switch on and off', () => {
  test('with Board on (its compaction part) the word-for-word prompt carries the task lines', () => {
    const prompt = codexCompactPrompt(SESSION, [BOARD_ADDS]);
    expect(squash(prompt)).toContain(squash(BASE_KEEP));
    expect(prompt).toContain(BASE_REABSORB);
    expect(prompt).toContain('fy task show <task id>');
    expect(prompt).toContain('fy board status');
    expect(prompt).not.toContain(COMPACTION_SESSION_PLACEHOLDER);
  });

  test('with Board off (no part) it is core’s alone and names no plugin', () => {
    expect(codexCompactPrompt(SESSION)).toBe(CODEX_COMPACT_PROMPT);
    expect(CODEX_COMPACT_PROMPT).not.toMatch(/task|board|agenda|topic|rule/iu);
    expect(CODEX_COMPACT_PROMPT).toContain('2. Messages you still owe');
  });
});

describe('the Codex compaction prompt where one list holds everything', () => {
  const text = codexCompactPrompt(SESSION, [
    { reabsorb: 'the agenda' },
    {
      reabsorb: '',
      list: {
        keep: 'It is added for you.',
        opening: { compact: 'a', clear: 'b' },
        commands: [],
        firstStep: 'First step: run `fy map`.',
      },
    },
  ]);

  test('ends with the one first step, and says nowhere that the list comes by itself', () => {
    expect(text).toEndWith('word for word:\nFirst step: run `fy map`.');
    expect(text).toStartWith('Write a handoff summary');
    expect(text).not.toContain('added for you');
    expect(text).not.toContain('the agenda');
  });
});
