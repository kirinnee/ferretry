import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'bun:test';
import {
  FERRET_CHANNEL_FOLDER,
  FERRET_SESSIONS_FOLDER,
  FERRET_TURNS_FOLDER,
  type LaunchPart,
  ferretTurnFile,
  ferretTurnFileName,
} from '@ferretry/core-ferrets/contract';
import should from 'should';
import { homeText } from '../../daemon/lib/harness/launch.ts';
import {
  CLAUDE_CLEAR_COMMAND,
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

/** The ferret's session folder as the hook spells it with no `FY_HOME` in the pane: a plain stand-in for the home. */
const folderOf = (id: string, home = '<your Ferretry home>'): string => `${home}/${FERRET_SESSIONS_FOLDER}/${id}`;

describe('the compaction hooks in the fixed layer', () => {
  it('prints, after a compaction, the assignment, the agenda and the owed messages with the 5.0 verbs and this ferret’s id, and no verb the work switch turns off', async () => {
    const { code, out, err } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42', FY_TOKEN: SECRET });
    should(code).equal(0);
    should(err).equal('');
    for (const needle of [
      'You were just compacted',
      'session sess-42',
      `${folderOf('sess-42')}/${ferretTurnFile(1)}`,
      'Your assignment',
      'Your rules and topics, if you have any',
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
    should(out).containEql(`${folderOf('<your session id>')}/${ferretTurnFile(1)}`);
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
  `1. Your assignment: read the file \`${folderOf('sess-42')}/${ferretTurnFile(1)}\` if it is there (it is your first turn and names what to do) and follow it.`,
  '2. Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
  '3. Your rules and topics, if you have any: `fy agenda all` prints your rules in force and your topics with every open item on one page; `fy agenda rules` prints the rules alone; `fy topic ls` marks yours; `fy topic show <id>` for each of yours, `fy topic agenda show <id>` for each item.',
  '4. Your other open agenda items: `fy agenda ls`, then `fy agenda show <id>` for each.',
  '5. Messages you still owe a reply to: `fy transcript sess-42 --tail`, then answer with `fy reply <id> <text>`.',
  'Then carry on with your next step. Do not ask the owner for what your assignment or agenda already says.',
].join('\n');

const BASE_KEEP =
  'When you summarise this conversation, keep: your assignment and how far you are; your task id and its status (now, done so far, next); your topic ids and open agenda item ids; the rules in force from the owner (their ids and words); every message you still owe a reply to and who sent it; and the branch and PR links you own. After the compaction you will be told to read the assignment, the task, the agenda, the rules and the owed messages again, so the summary must name where each one is.';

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
    should({ PreCompact: hooks.PreCompact.slice(0, 1), SessionStart: hooks.SessionStart.slice(0, 2) }).eql(
      JSON.parse(JSON.stringify({ ...CLAUDE_COMPACTION_HOOKS })),
    );
    const reabsorb = await run(hooks.SessionStart[0]?.hooks[0]?.command ?? '', { FY_SESSION_ID: 'sess-42' });
    const keep = await run(hooks.PreCompact[0]?.hooks[0]?.command ?? '', {});
    should(reabsorb.out).not.match(/\bfy (?:task|board)\b/u);
    should(reabsorb.out).containEql('4. Messages you still owe');
    should(keep.out).not.containEql('task');
  });
});

describe('the re-read hook hands over `fy agenda all`, and falls back to today’s sentence', () => {
  /** A folder with a stand-in `fy` script on the PATH: what it prints, and what it does, is the case. */
  async function withFy(body: string, check: (path: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'hook-fy-'));
    try {
      await writeFile(join(dir, 'fy'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      await check(`${dir}:/usr/bin:/bin`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const PAGE = 'Your topics and agenda items (sess-42)\nA102  Speed numbers\n    A107  [choice]  ANSWERED, your turn';

  it('prints the lines around the page, once, and no "go and look" sentence', async () => {
    await withFy(
      `[ "$1 $2" = "agenda all" ] && printf '%s\\n' '${PAGE.replaceAll('\n', "' '")}' || exit 3`,
      async path => {
        const { code, out, err } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42', PATH: path });
        should(code).equal(0);
        should(err).equal('');
        should(out).containEql('This is session sess-42.');
        should(out).containEql(`${folderOf('sess-42')}/${ferretTurnFile(1)}`);
        should(out).containEql('fy transcript sess-42 --tail');
        should(out).containEql('Your rules, topics and open agenda items are printed below');
        should(out).containEql('A107  [choice]  ANSWERED, your turn');
        should(out.split('A107').length).equal(2);
        should(out).not.containEql('fy topic ls');
        should(out).not.containEql('fy agenda ls');
        should(out).not.containEql('%s');
        // The page sits between the assignment and the owed messages.
        should(out.indexOf('Your assignment')).be.below(out.indexOf('A107'));
        should(out.indexOf('A107')).be.below(out.indexOf('Messages you still owe'));
      },
    );
  });

  it('leaves no child behind: the watching sleep is gone when the hook has printed the page', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hook-nap-'));
    try {
      const pidFile = join(dir, 'nap.pid');
      await writeFile(join(dir, 'fy'), `#!/bin/sh\n/bin/sleep 0.5\nprintf '%s\\n' page\n`, { mode: 0o755 });
      // A stand-in sleep that says its own pid, then is the real one.
      await writeFile(join(dir, 'sleep'), `#!/bin/sh\necho $$ > ${pidFile}\nexec /bin/sleep "$@"\n`, { mode: 0o755 });
      const { code, out } = await run(CLAUDE_REABSORB_COMMAND, {
        FY_SESSION_ID: 'sess-42',
        PATH: `${dir}:/usr/bin:/bin`,
      });
      should(code).equal(0);
      should(out).containEql('page');
      await Bun.sleep(300);
      const pid = Number(
        (
          await Bun.file(pidFile)
            .text()
            .catch(() => '')
        ).trim(),
      );
      // The stand-in must have run: a missing pid file is a failure, not a pass.
      should(Number.isInteger(pid) && pid > 0).equal(true);
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      should(alive).equal(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prints a page that holds a percent sign or a backslash exactly as it is', async () => {
    await withFy(`printf '%s\\n' '100% done \\n and \\\\ kept'`, async path => {
      const { out } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42', PATH: path });
      should(out).containEql('100% done \\n and \\\\ kept');
    });
  });

  it('an fy that fails, prints nothing, or is missing gives today’s sentence and exit 0', async () => {
    for (const body of ['exit 1', 'exit 0', 'echo boom >&2; exit 2', 'echo half a page; exit 1']) {
      await withFy(body, async path => {
        const { code, out } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42', PATH: path });
        should(code).equal(0);
        should(out).containEql('Your rules and topics, if you have any');
        should(out).containEql('fy agenda ls');
      });
    }
    const { code, out } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42' });
    should(code).equal(0);
    should(out).containEql('fy topic ls');
  });

  it('an fy that hangs is given up on, and the sentence is printed', async () => {
    await withFy('exec sleep 30', async path => {
      const { code, out } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42', PATH: path });
      should(code).equal(0);
      should(out).containEql('Your rules and topics, if you have any');
    });
  }, 20_000);
});

/** The same Board part the compaction tests use, as a value of its own so the clear tests can hand it to a launch. */
const BOARD_ADDS_CLEAR: LaunchPart = {
  kind: 'compaction',
  reabsorb:
    'Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
  keep: 'your task id and its status (now, done so far, next)',
  reread: 'the task',
};

describe('the page after a /clear (the hook with the matcher clear)', () => {
  /** A folder with a stand-in `fy` that answers `agenda all` with a page, and the PATH that finds it. */
  async function withPage(check: (path: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'hook-clear-'));
    try {
      await writeFile(
        join(dir, 'fy'),
        `#!/bin/sh\n[ "$1 $2" = "agenda all" ] && printf '%s\\n' 'Your topics and agenda items (sess-42)' 'A107  [choice]  ANSWERED, your turn' || exit 3\n`,
        { mode: 0o755 },
      );
      await check(`${dir}:/usr/bin:/bin`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('opens with a sentence that is true for a clear, and hands over the same page', async () => {
    await withPage(async path => {
      const { code, out, err } = await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: 'sess-42', PATH: path });
      should(code).equal(0);
      should(err).equal('');
      should(out).containEql(
        'Your context was cleared, so all of your earlier context is gone. This is session sess-42.',
      );
      should(out).not.containEql('compacted');
      // The rules a ferret keeps are on that page too: after a clear it is told so, as after a compaction.
      should(out).containEql('Your rules, topics and open agenda items are printed below');
      should(out).containEql(`${folderOf('sess-42')}/${ferretTurnFile(1)}`);
      should(out).containEql('A107  [choice]  ANSWERED, your turn');
      should(out).containEql('fy transcript sess-42 --tail');
      should(out).not.containEql('%s');
    });
  });

  it('arrives the same for an API-key login, which Ferretry does not follow into the new conversation file', async () => {
    // The hook reads only the ferret's own id from its pane: no login, no conversation id, no key is needed or printed.
    await withPage(async path => {
      for (const login of [{}, { ANTHROPIC_API_KEY: SECRET }, { CLAUDE_CODE_OAUTH_TOKEN: SECRET }] as Record<
        string,
        string
      >[]) {
        const { code, out } = await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: 'sess-42', PATH: path, ...login });
        should(code).equal(0);
        should(out).containEql('A107  [choice]  ANSWERED, your turn');
        should(out).not.containEql(SECRET);
      }
    });
  });

  it('gives the cleared sentence, not the compaction one, when the page cannot be had', async () => {
    const { code, out } = await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: 'sess-42' });
    should(code).equal(0);
    should(out).containEql('Your context was cleared');
    should(out).containEql('fy topic ls');
    should(out).not.containEql('compacted');
  });

  it('hands a helper only its own page: the stand-in answers by the session id the pane carries, and the lead’s page never shows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hook-helper-'));
    try {
      await writeFile(
        join(dir, 'fy'),
        `#!/bin/sh\n[ "$1 $2" = "agenda all" ] || exit 3\ncase "$FY_SESSION_ID" in lead-1) printf '%s\\n' 'LEAD-ONLY topic T9';; *) printf '%s\\n' 'You raise none here; your lead does.';; esac\n`,
        { mode: 0o755 },
      );
      const path = `${dir}:/usr/bin:/bin`;
      const helper = await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: 'helper-2', PATH: path });
      should(helper.out).containEql('This is session helper-2.');
      should(helper.out).containEql('You raise none here; your lead does.');
      should(helper.out).not.containEql('LEAD-ONLY');
      const lead = await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: 'lead-1', PATH: path });
      should(lead.out).containEql('LEAD-ONLY topic T9');
      should(lead.out).not.containEql('helper-2');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('with Board on, the clear hook carries the task lines too, and with Board off it names no task verb', async () => {
    const groups = (parts: readonly LaunchPart[]) =>
      (
        JSON.parse(
          homeText({
            folder: '/work',
            permissionMode: 'auto',
            instructions: [],
            parts,
            settings: new Map(),
            hooks: new Map(),
          }).overlay,
        ).hooks as { SessionStart: { matcher?: string; hooks: { command: string }[] }[] }
      ).SessionStart.find(group => group.matcher === 'clear')?.hooks[0]?.command ?? '';
    const on = await run(groups([BOARD_ADDS_CLEAR]), { FY_SESSION_ID: 'sess-42' });
    should(on.out).containEql('Your context was cleared');
    should(on.out).containEql('fy task show <task id>');
    const off = await run(groups([]), { FY_SESSION_ID: 'sess-42' });
    should(off.out).containEql('Your context was cleared');
    should(off.out).not.match(/\bfy (?:task|board)\b/u);
  });

  it('costs next to nothing for a ferret with nothing open: the lines around an empty page stay under 1,450 bytes (about 1,300 measured, 190 words; the compaction one 800)', async () => {
    // The page an empty ferret gets is core Asks's own sentence (its own test pins it); the hook adds only the framing around it.
    const EMPTY =
      'You hold no open topics or items. A lead records work with `fy topic new --file t.yaml`; a helper tells its lead.';
    await withPage(async path => {
      const dir = path.split(':')[0] ?? '';
      await writeFile(
        join(dir, 'fy'),
        `#!/bin/sh\n[ "$1 $2" = "agenda all" ] && printf '%s\\n' '${EMPTY}' || exit 3\n`,
        { mode: 0o755 },
      );
      const { out } = await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: 'mwk9aqzd-bd4e1844', PATH: path });
      const bytes = Buffer.byteLength(out);
      should(out).containEql(EMPTY);
      should(bytes).be.below(1_450);
    });
  });

  it('names no `fy logs`, and every path it names is a file a ferret can open in its own session folder (after a clear and after a compaction)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'hook-home-'));
    try {
      const id = 'mwk9aqzd-bd4e1844';
      const folder = `${home}/${FERRET_SESSIONS_FOLDER}/${id}`;
      await mkdir(`${folder}/${FERRET_TURNS_FOLDER}`, { recursive: true });
      await mkdir(`${folder}/${FERRET_CHANNEL_FOLDER}`, { recursive: true });
      await writeFile(`${folder}/${ferretTurnFile(1)}`, 'Do the made-up task.\n');
      await writeFile(`${folder}/${FERRET_TURNS_FOLDER}/${ferretTurnFileName(2)}`, 'A later long message.\n');
      await writeFile(`${folder}/${FERRET_CHANNEL_FOLDER}/queued-abc.md`, 'A queued long message.\n');
      await withPage(async path => {
        for (const command of [CLAUDE_CLEAR_COMMAND, CLAUDE_REABSORB_COMMAND]) {
          const { code, out } = await run(command, { FY_SESSION_ID: id, FY_HOME: home, PATH: path });
          should(code).equal(0);
          should(out).not.containEql('fy logs');
          should(out).not.containEql('%F');
          const named = [...out.matchAll(/`(\/[^`]+)`/gu)].map(each => each[1] ?? '');
          should(named).containEql(`${folder}/${ferretTurnFile(1)}`);
          for (const file of named.filter(each => !each.includes('*')))
            should(await Bun.file(file).exists()).equal(true);
          for (const glob of named.filter(each => each.includes('*'))) {
            const pattern = new RegExp(`^${basename(glob).replaceAll('.', '\\.').replaceAll('*', '.*')}$`, 'u');
            should((await readdir(dirname(glob))).filter(name => pattern.test(name))).not.eql([]);
          }
        }
        // After a clear the later files are named and the transcript line says what it shows; after a compaction it is the old line.
        const cleared = (await run(CLAUDE_CLEAR_COMMAND, { FY_SESSION_ID: id, FY_HOME: home, PATH: path })).out;
        should(cleared).containEql(`${folder}/${FERRET_TURNS_FOLDER}/${ferretTurnFileName(2)}`);
        should(cleared).containEql(`${folder}/${FERRET_CHANNEL_FOLDER}/queued-*.md`);
        should(cleared).containEql('shows only what came after the clear');
        should(cleared).containEql(
          'It may be done already, in part or whole: look at your branch, PR and messages first.',
        );
        should(cleared).containEql('anywhere. If you have a lead, tell your lead that your context was cleared.');
        should(cleared).not.containEql('ask whoever');
        should(cleared).containEql('short messages sent before it are not listed anywhere');
        const compacted = (await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: id, FY_HOME: home, PATH: path })).out;
        should(compacted).containEql(`fy transcript ${id} --tail`);
        should(compacted).not.containEql('shows only what came after the clear');
        should(compacted).not.containEql('It may be done already');
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('leaves the compaction text as it was', async () => {
    const { out } = await run(CLAUDE_REABSORB_COMMAND, { FY_SESSION_ID: 'sess-42' });
    should(out).containEql('You were just compacted');
    should(out).not.containEql('cleared');
  });

  it('is in the overlay of a launch next to the compaction one, and nothing is printed for a resume or a first start', () => {
    const groups = (
      JSON.parse(
        homeText({
          folder: '/work',
          permissionMode: 'auto',
          instructions: [],
          parts: [],
          settings: new Map(),
          hooks: new Map(),
        }).overlay,
      ).hooks as { SessionStart: { matcher?: string; hooks: { command: string }[] }[] }
    ).SessionStart;
    const printing = groups.filter(group => group.hooks.some(hook => hook.command.includes('fy agenda all')));
    should(printing.map(group => group.matcher)).eql(['compact', 'clear']);
    should(CLAUDE_COMPACTION_HOOKS.SessionStart.map(group => group.matcher)).not.containEql('resume');
    should(CLAUDE_COMPACTION_HOOKS.SessionStart.map(group => group.matcher)).not.containEql('startup');
  });
});
