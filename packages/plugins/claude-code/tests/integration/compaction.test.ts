import { describe, it } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { homeText } from '../../daemon/lib/harness/launch.ts';
import {
  CLAUDE_COMPACTION_HOOKS,
  CLAUDE_KEEP_COMMAND,
  CLAUDE_REABSORB_COMMAND,
} from '../../daemon/lib/harness/compaction.ts';

/**
 * What the two compaction hook commands PRINT, run by a real `sh` the way Claude runs a hook (the unit tier starts no
 * program): the reabsorb and the keep text, with a session id and without one, and with the work switch on and off. Which
 * events carry the hooks and which verbs the lines name is the unit file of this name.
 */

/** Runs a hook command the way Claude does (`sh -c`), with only the environment given: a secret is planted to prove it never prints. */
async function run(command: string, env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn(['sh', '-c', command], {
    env: { PATH: '/usr/bin:/bin', ...env },
    stdin: Buffer.from(''),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const code = await child.exited;
  return { code, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() };
}

const SECRET = 'sk-ant-secret-value-1234';

describe('the compaction hooks in the fixed layer', () => {
  it('prints, after a compaction, the assignment, the agenda and the owed messages with the 5.0 verbs and this ferret’s id, and no verb the work switch turns off', async () => {
    const { code, out, err } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42', FY_TOKEN: SECRET });
    should(code).equal(0);
    should(err).equal('');
    for (const needle of [
      'You were just compacted',
      'session sess-42',
      'fy logs sess-42 --turn 1',
      'Your assignment',
      'Your topics, if you have any',
      'fy topic ls',
      'fy topic show <id>',
      'fy topic agenda show <id>',
      'Your other open agenda items',
      'fy agenda ls',
      'fy agenda show <id>',
      'owe a reply',
      'fy transcript sess-42 --tail',
      'fy reply <id> <text>',
    ])
      should(out).containEql(needle);
    // The work switch (Board, Agenda, Loops) can be off: this text names none of its verbs. Board's own instruction
    // (given only while Board is on) tells a ferret to re-read its task after a compaction.
    should(out).not.match(/\bfy (?:task|board)\b/u);
    should(out).not.containEql('%s');
    should(out).not.containEql(SECRET);
  });

  it('still prints, with a plain stand-in, in a pane that has no session id', async () => {
    const { code, out } = await run(CLAUDE_REABSORB_COMMAND, {});
    should(code).equal(0);
    should(out).containEql('fy logs <your session id> --turn 1');
  });

  it('prints before a compaction what the summary must keep, and nothing secret', async () => {
    const { code, out, err } = await run(CLAUDE_KEEP_COMMAND, { FY_SESSION_ID: 'sess-42', FY_TOKEN: SECRET });
    should(code).equal(0);
    should(err).equal('');
    for (const needle of ['your assignment', 'your topic ids and open agenda item ids', 'owe a reply', 'PR links'])
      should(out).containEql(needle);
    should(out).not.containEql('task');
    should(out).not.containEql('card');
    should(out).not.containEql(SECRET);
  });
});

/** The two Claude payloads as they were before the work switch moved Board's lines out (the base wording, Board on). */
const BASE_REABSORB = [
  'You were just compacted, so part of your earlier context is gone. This is session sess-42.',
  'Before you continue, take back in everything you still owe:',
  '1. Your assignment: read your first turn again with `fy logs sess-42 --turn 1`; it names the turn file to read and follow.',
  '2. Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
  '3. Your topics, if you have any: `fy topic ls` marks yours and the items open on them; `fy topic show <id>` for each of yours, `fy topic agenda show <id>` for each item.',
  '4. Your other open agenda items: `fy agenda ls`, then `fy agenda show <id>` for each.',
  '5. Messages you still owe a reply to: `fy transcript sess-42 --tail`, then answer with `fy reply <id> <text>`.',
  'Then carry on with your next step. Do not ask the owner for what your assignment or agenda already says.',
].join('\n');

const BASE_KEEP =
  'When you summarise this conversation, keep: your assignment and how far you are; your task id and its status (now, done so far, next); your topic ids and open agenda item ids; every message you still owe a reply to and who sent it; and the branch and PR links you own. After the compaction you will be told to read the assignment, the task, the agenda and the owed messages again, so the summary must name where each one is.';

/** What Board hands a launch while it is on, in the words Board owns (its own test pins the same words). */
const BOARD_ADDS = {
  kind: 'compaction',
  reabsorb:
    'Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
  keep: 'your task id and its status (now, done so far, next)',
  reread: 'the task',
} as const;

const squash = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

describe('the compaction hooks a launch writes, with the work switch on and off', () => {
  const overlayHooks = (parts: readonly LaunchPart[]) =>
    JSON.parse(
      homeText({
        folder: '/work',
        permissionMode: 'auto',
        instructions: [],
        parts,
        settings: new Map(),
        hooks: new Map(),
      }).overlay,
    ).hooks as {
      SessionStart: { hooks: { command: string }[] }[];
      PreCompact: { hooks: { command: string }[] }[];
    };

  it('with Board on (its compaction part), the ACTUAL payloads carry the task lines: the base wording', async () => {
    const hooks = overlayHooks([BOARD_ADDS]);
    const reabsorb = await run(hooks.SessionStart[0]?.hooks[0]?.command ?? '', { FY_SESSION_ID: 'sess-42' });
    const keep = await run(hooks.PreCompact[0]?.hooks[0]?.command ?? '', { FY_SESSION_ID: 'sess-42' });
    should(squash(reabsorb.out)).equal(squash(BASE_REABSORB));
    should(squash(keep.out)).equal(squash(BASE_KEEP));
    should(reabsorb.out).containEql('fy task show <task id>');
    should(reabsorb.out).containEql('fy board status');
    should(keep.out).containEql('your task id and its status');
  });

  it('with Board off (no part), the payloads are core’s alone and name no task or board verb', async () => {
    const hooks = overlayHooks([]);
    should({ PreCompact: hooks.PreCompact.slice(0, 1), SessionStart: hooks.SessionStart.slice(0, 1) }).eql(
      JSON.parse(JSON.stringify({ ...CLAUDE_COMPACTION_HOOKS })),
    );
    const reabsorb = await run(hooks.SessionStart[0]?.hooks[0]?.command ?? '', { FY_SESSION_ID: 'sess-42' });
    const keep = await run(hooks.PreCompact[0]?.hooks[0]?.command ?? '', {});
    should(reabsorb.out).not.match(/\bfy (?:task|board)\b/u);
    should(reabsorb.out).containEql('4. Messages you still owe');
    should(keep.out).not.containEql('task');
  });
});
