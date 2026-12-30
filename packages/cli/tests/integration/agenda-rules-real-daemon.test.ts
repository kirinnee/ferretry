import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE RULES OF THE AGENDA, one row each, through the real `fy` on a real daemon. An item is a ferret's: nothing raises one by itself but what stands in the list below with
 * its reason, and nobody but its ferret, a lead above it and the owner ends or changes it. A round that breaks a rule is red here, whatever its own rows say.
 */
setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      ...['iris', 'moss', 'reed', 'fern'].map(id => ({ id, mode: 'auto' as const })),
      // One the owner chats with, as they do with most leads.
      { id: 'sage', mode: 'interactive' as const },
      { id: 'wren', mode: 'auto' as const, parent: 'reed' },
    ],
    {},
    { workOn: true, background: true, preload: join(import.meta.dir, 'support/quick-sweep-preload.ts') },
  );
});
afterAll(async () => await daemon?.dispose());

const ROOT = join(import.meta.dir, '../../../..');
/** Asks' own ways to raise something. */
const RAISES = /(?:\basks|\bbase|\bagenda)\??\.(?:raise|raiseRequest|raiseAgenda|notify)\??\.?\(/gu;

const NEXT = 'goes with the next change';
const OWN_ACT = 'the ferret asked for it and may not give it itself';
const SILENT = 'the ferret cannot speak';
const NOBODYS = 'about no ferret’s work';

/**
 * EVERY PLACE OF THE PROGRAM THAT RAISES SOMETHING, with how often and why no ferret does it. A new one, and a second one in a file that stands here, is red until its
 * reason is written down. The Board has one, its door (`board-door.ts`): the limit of a day, and the question for a yes, which no list shows.
 */
const PROGRAM_RAISES: Readonly<Record<string, readonly [times: number, why: string]>> = {
  'plugins/board/daemon/board-door.ts': [1, 'money: the limit of a day; a yes to a plan is seen on a ferret’s item'],
  // They go the Board's way next: its ferret first, else its lead, else the task.
  'plugins/loops/daemon/lib/items/owner-items.ts': [
    2,
    `${NEXT}: a watch that needs a yes (its ferret's own ask), the quiet line of one that started`,
  ],
  'plugins/loops/daemon/lib/items/lead-ended-items.ts': [1, `${NEXT}: a result whose lead has ended`],
  'plugins/loops/daemon/lib/items/stuck-run-items.ts': [1, `${NEXT}: a task that stopped moving; the full disk stays`],
  // What a ferret asked for in this moment, and may not give itself.
  'plugins/accounts/daemon/lib/change-password/service.ts': [1, `${OWN_ACT}: a new password`],
  'plugins/accounts/daemon/lib/device-codes/service.ts': [1, `${OWN_ACT}: a code of a device`],
  'plugins/accounts/daemon/lib/just-in-time/service.ts': [1, `${OWN_ACT}: a login for one step`],
  'plugins/accounts/daemon/lib/phone-approval/service.ts': [1, `${OWN_ACT}: a tap on a phone`],
  'plugins/accounts/daemon/lib/secrets/login-recipes.ts': [1, `${OWN_ACT}: how a sign-in goes`],
  'plugins/accounts/daemon/lib/secure-copy/account-saves.ts': [1, `${OWN_ACT}: a login to be kept`],
  'plugins/accounts/daemon/lib/sign-in-approval/asks.ts': [7, `${OWN_ACT}: a sign-in, and its steps`],
  'plugins/accounts/daemon/lib/ssh-keys/asks.ts': [1, `${OWN_ACT}: a key`],
  'plugins/accounts/daemon/lib/ssh-keys/grants.ts': [1, `${OWN_ACT}: a key`],
  'plugins/accounts/daemon/lib/two-factor-agenda.ts': [1, `${OWN_ACT}: a second factor`],
  'plugins/accounts/daemon/lib/two-factor-seeds.ts': [1, `${OWN_ACT}: a second factor`],
  'plugins/browsers/daemon/chrome-question/service.ts': [1, `${OWN_ACT}: a browser this computer does not have`],
  'plugins/create/daemon/lib/spend.ts': [1, `${OWN_ACT}: money`],
  'plugins/create/daemon/lib/spend-recovery.ts': [1, `${OWN_ACT}: money that may have been spent`],
  'plugins/git-accounts/daemon/features/owner-question/owner-question.ts': [1, `${OWN_ACT}: a merge or a push`],
  'plugins/mcp/daemon/adapters/repo-files-asks.ts': [1, `${OWN_ACT}: the tools a repository brings`],
  'plugins/mcp/daemon/adapters/sign-in-asks.ts': [1, `${OWN_ACT}: a sign-in`],
  'plugins/tools/daemon/adapters/asks-needs.ts': [1, `${OWN_ACT}: a tool`],
  'plugins/tools/daemon/lib/need-service.ts': [1, `${OWN_ACT}: a tool`],
  'core/kernel/host/config/ferret-asks.ts': [1, `${OWN_ACT}: a setting`],
  'core/kernel/host/config/held-requests.ts': [2, `${OWN_ACT}: a setting that waits`],
  'core/vault/daemon/adapters/inputs/asks.ts': [1, `${OWN_ACT}: a password or a code`],
  // The ferret stands at a prompt of its own program and can say nothing.
  'plugins/conversation/daemon/prompts/adapters/prompt-asks.ts': [2, SILENT],
  'plugins/conversation/daemon/questions/adapters/question-asks.ts': [1, SILENT],
  'plugins/warden/daemon/asks.ts': [4, `${SILENT}, or the whole computer is in trouble`],
  // About no ferret's work: a login, a device, a plugin, the settings.
  'plugins/access/daemon/lib/pair-asks/service.ts': [1, `${NOBODYS}: a new device`],
  'plugins/accounts/daemon/lib/identity-relink.ts': [1, `${NOBODYS}: a sign-in to link again`],
  'plugins/git-accounts/daemon/features/signed-out/notices.ts': [1, `${NOBODYS}: a login that ended`],
  'plugins/logins/daemon/lib/health/ask-ahead.ts': [1, `${NOBODYS}: logins that end soon`],
  'plugins/logins/daemon/lib/notices/service.ts': [2, `${NOBODYS}: a login that ended or reached its limit`],
  'plugins/mcp/daemon/lib/evening.ts': [1, `${NOBODYS}: sign-ins that end over night`],
  'plugins/plugin-host/daemon/lib/service.ts': [1, `${NOBODYS}: a plugin that changed`],
  'plugins/runtimes/daemon/lib/service/left-key-notice.ts': [
    1,
    `${NOBODYS}: a key that does not count beside its login`,
  ],
  'core/asks/contract/v2/reconcile-one-off.ts': [1, 'the shared way of the ones above'],
};

const sources = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      // What the Board calls so in its own `lib` are its ports: no file there holds Asks.
      return path.endsWith('plugins/board/daemon/lib') ||
        ['node_modules', 'tests', 'testing', 'app', 'cli', 'dist'].includes(entry.name)
        ? []
        : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });

const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done;
};
interface Shown {
  readonly task: {
    readonly id: string;
    readonly work: { readonly stage: string; readonly spec?: { readonly approved?: unknown } };
    readonly history: readonly { readonly type: string; readonly text?: string }[];
  };
}
const shown = async (id: string) => ((await ran('owner', 'task', 'show', id, '--json')).json as Shown).task;
const toRead = async (id: string): Promise<string> =>
  (await shown(id)).history.flatMap(({ text }) => (text?.startsWith('To read: ') === true ? [text] : [])).join('\n');
/** All that waits for the owner, as the app's lists read it. */
const agenda = async (): Promise<string> => {
  const read = await daemon.call('GET', '/v1/agenda/asks?in=me');
  expect(read.status, read.text).toBe(200);
  return read.text;
};
const until = async (holds: () => Promise<boolean>): Promise<boolean> => {
  for (const end = Date.now() + 40_000; Date.now() < end; await Bun.sleep(500)) if (await holds()) return true;
  return false;
};
/** The owner's own ask in the hands of this ferret. */
const wish = async (ferret: string, title: string, kind: string, size: string): Promise<string> => {
  const flags = ['--kind', 'chore', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', ferret, '--json'];
  const { id } = ((await ran('owner', 'task', 'new', title, ...flags)).json as Shown).task;
  await ran(ferret, 'task', 'triage', id, '--kind', kind, '--size', size, '--risk', 'low');
  return id;
};
const FORMED: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the shed is blue',
  '## Built check': '- run: look at it (proves G1)',
  '## Fits with the open work': 'nothing fits: a shed of its own',
};
/** The template with words under each heading. */
const planOf = async (ferret: string, task: string): Promise<void> => {
  const lines = (await ran(ferret, 'task', 'spec', '--template', 'make')).out.split('\n');
  const plan = lines.flatMap(line => (line.startsWith('## ') ? [line, FORMED[line] ?? 'said', ''] : [line])).join('\n');
  const sent = await daemon.fy(ferret, ['task', 'spec', task, '--file', '-'], daemon.home, plan);
  expect(sent.code, sent.err).toBe(0);
};
const stops = async (ferret: string): Promise<void> =>
  expect((await daemon.call('POST', `/v1/ferrets/${ferret}/stop`, {})).status).toBe(200);

describe('nothing but a ferret raises an item', () => {
  it('every place of the program that raises something is known, with its reason', () => {
    const found: Record<string, number> = {};
    for (const part of ['plugins', 'core'])
      for (const file of sources(join(ROOT, 'packages', part))) {
        const times = [...readFileSync(file, 'utf8').matchAll(RAISES)].length;
        if (times > 0) found[relative(join(ROOT, 'packages'), file)] = times;
      }
    expect(found).toEqual(Object.fromEntries(Object.entries(PROGRAM_RAISES).map(([file, [times]]) => [file, times])));
  });

  it('the Board raises none for a result, a plan or a yes that reached nobody: the task says it', async () => {
    const done = await wish('iris', 'Wind the kitchen clock', 'act', 'tiny');
    await ran('iris', 'task', 'stage', done, 'done', '--reason', 'the clock runs again');
    await stops('iris');

    const plan = await wish('moss', 'Paint the garden shed', 'make', 'small');
    await planOf('moss', plan);
    await stops('moss');

    expect(
      await until(async () => (await toRead(done)) !== '' && (await toRead(plan)) !== ''),
      await daemon.warnings(),
    ).toBe(true);
    await Bun.write(join(daemon.home, '..', 'ahead'), '2');
    await Bun.sleep(3_000);
    const open = await agenda();
    for (const title of ['kitchen clock', 'garden shed']) expect(open).not.toContain(title);
    // The plan is whole on its task, and the yes is given there.
    await ran('owner', 'task', 'approve', plan);
    expect((await shown(plan)).work.spec?.approved).toBeDefined();
  });
});

describe('the Board moves nothing by itself', () => {
  it('what another ferret holds stays where it is and with that ferret, also when it has ended: its lead moves it', async () => {
    const own = [
      '--kind',
      'chore',
      '--ask',
      'Plan the feast.',
      '--ask-source',
      'the owner',
      '--assignee',
      'reed',
      '--json',
    ];
    const above = ((await ran('owner', 'task', 'new', 'Plan the feast', ...own)).json as Shown).task.id;
    const asked = ['--kind', 'chore', '--ask', 'Count the chairs.', '--ask-source', 'the owner'];
    const flags = [...asked, '--parent', above, '--assignee', 'wren', '--json'];
    const piece = ((await ran('reed', 'task', 'new', 'Count the chairs', ...flags)).json as Shown).task.id;
    const before = (await shown(piece)).work.stage;

    await ran('reed', 'task', 'triage', above, '--kind', 'act', '--size', 'small', '--risk', 'low');
    await Bun.sleep(3_000);

    expect((await shown(piece)).work.stage).toBe(before);
    await ran('reed', 'task', 'stage', piece, 'work', '--reason', 'wren counts them now');
    expect(await shown(piece)).toMatchObject({ assignee: 'wren', work: { stage: 'work' } });

    // A task of its own, not a part: the owner sorts it, for a helper may not.
    const asks = ['--kind', 'chore', '--ask', 'Sweep the hall.', '--ask-source', 'the owner', '--assignee', 'wren'];
    const alone = ((await ran('owner', 'task', 'new', 'Sweep the hall', ...asks, '--json')).json as Shown).task.id;
    await ran('owner', 'task', 'triage', alone, '--kind', 'act', '--size', 'tiny', '--risk', 'low');
    expect(await shown(alone)).toMatchObject({ assignee: 'wren', work: { stage: 'work' } });
    await stops('wren');
    await Bun.write(join(daemon.home, '..', 'ahead'), '4');
    await Bun.sleep(5_000);

    for (const id of [piece, alone])
      expect(await shown(id)).toMatchObject({ assignee: 'wren', work: { stage: 'work' } });
  });

  it('the lead of a task that waited hears once that it can go ahead, also one the owner chats with, and moves it itself', async () => {
    const waiting = await wish('sage', 'Put the bench out', 'act', 'tiny');
    const first = await wish('sage', 'Dry the paint', 'act', 'tiny');
    await ran('sage', 'task', 'depend', waiting, first);
    const { stage } = (await shown(waiting)).work;
    // The board looks every second here: it has seen the task wait.
    await Bun.sleep(3_000);
    // What was sent to it, as the daemon records every send: one line for each step of a send, so a send counts by its id.
    const record = join(daemon.home, 'state/conversation/sage/sends.jsonl');
    const heard = async (): Promise<number> => {
      const file = Bun.file(record);
      const lines = (await file.exists()) ? (await file.text()).trim().split('\n') : [];
      const sent = lines.filter(line => line.includes(`&${waiting} can go ahead: &${first} `));
      return new Set(sent.map(line => (JSON.parse(line) as { sendId: string }).sendId)).size;
    };
    expect(await heard()).toBe(0);

    await ran('sage', 'task', 'stage', first, 'done', '--reason', 'it is dry');

    expect(await until(async () => (await heard()) > 0), await daemon.warnings()).toBe(true);
    await Bun.sleep(3_000);
    expect(await heard()).toBe(1);
    expect((await shown(waiting)).work.stage).toBe(stage);
  });
});

describe('a lead is told when its task can go on', () => {
  /** What the board remembers of what it has seen and said, as it writes it after every look. */
  const seen = async (): Promise<string> => await Bun.file(join(daemon.home, 'state/board/sweep.json')).text();

  it('at the time it was snoozed until, once, and the task stays where it is', async () => {
    const task = await wish('reed', 'Open the shutters', 'act', 'tiny');
    const { stage } = (await shown(task)).work;
    // The daemon's clock stands hours ahead by now: the time is told by that clock.
    await Bun.write(join(daemon.home, '..', 'ahead'), '4');
    const at = new Date(Date.now() + 4 * 3_600_000 + 15_000).toISOString();

    await ran('reed', 'task', 'snooze', task, 'the shop opens', '--until', at);

    const said = async () => (await seen()).includes(`${task}:due:snoozed:${at}`);
    expect(await until(said), await daemon.warnings()).toBe(true);
    expect((await shown(task)).work.stage).toBe(stage);
    expect(await agenda()).not.toContain('Open the shutters');
    await ran('reed', 'task', 'unblock', task, '--kind', 'snoozed');
  });
});
