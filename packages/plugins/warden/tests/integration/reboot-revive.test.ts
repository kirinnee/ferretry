import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { askQuestion, wardenAsks } from '../support/asks.ts';
import { credential, runtime, tool } from '../support/pack.ts';

type FerretCausesRead = Parameters<FakeFerrets['setCauses']>[1];
type CauseActor = Extract<FerretCausesRead, { kind: 'read' }>['causes'][number]['actor'];

const NOW = Date.parse('2026-11-07T12:00:00.000Z');
const at = instantFromEpochMs(NOW - 60_000);
const launch = { act: 'start' as const, bootId: 'boot-1', at, actor: { kind: 'owner' as const } };

/** The stop ladder looks every ten seconds (never inside a sweep), and asks the first parent one minute after the stop. */
const TICK = 5_000;
const FIRST_QUESTION_MS = 70_000;

function world(
  options: {
    held?: boolean;
    budget?: 'over' | 'over-daily' | 'unreadable';
    /** What Usage's `reportedTimeZone()` answers: the zone a device really reported (Usage is off when absent). */
    reportedZone?: string;
    evidence?: FerretCausesRead;
    redact?: (text: string) => string;
  } = {},
) {
  const fake = fakeKernel({ config: wardenConfig(), start: new Date(NOW).toISOString() });
  const ferrets = new FakeFerrets();
  ferrets.setBootId('boot-2');
  ferrets.add({
    id: ferretId('dead'),
    mode: 'auto',
    runtime: 'work-wrapper',
    state: 'stopped',
    stateAt: at,
    cause: { kind: 'terminal_gone' },
  });
  ferrets.setCauses(ferretId('dead'), options.evidence ?? { kind: 'read', causes: [launch] });
  const conversation = fakeConversation();
  const { store, asks } = wardenAsks();
  const redact = options.redact ?? ((text: string) => text);
  const kernel =
    options.redact === undefined
      ? fake.kernel
      : ({
          ...fake.kernel,
          redaction: {
            read: async (work: (scope: { text(value: string): string }) => unknown) => await work({ text: redact }),
          },
        } as unknown as KernelPorts);
  const seed = new StateBootRecovery(fake.kernel.state, fake.kernel.clock).take(
    { ask: 'runtime', ferret: ferretId('dead'), harness: 'claude-code', runtime: 'work-wrapper' },
    true,
    new Date(NOW).toISOString(),
    'boot-2',
  );
  const mount = () =>
    createWardenSubsystem({
      kernel,
      ferrets,
      conversation,
      asks,
      usage: () =>
        options.reportedZone === undefined
          ? undefined
          : ({ headroomPercent: async () => undefined, reportedTimeZone: () => options.reportedZone } as never),
      board: () => undefined,
      accounts: () => ({ ownerHold: () => options.held === true }),
      runtimes: () =>
        ({
          autoResume: async () => true,
          catalog: async () => [runtime('work')],
          tools: async () => [tool('claude', true)],
          resolve: async () => ({ ok: true }),
        }) as unknown as RuntimesApi,
      logins: () => ({
        list: async () => {
          if (options.budget === 'unreadable') throw new Error('unreadable budget');
          return {
            logins: [
              credential(
                'work-login',
                options.budget === 'over'
                  ? { budget: { level: 'over_hard' } }
                  : options.budget === 'over-daily'
                    ? {
                        budget: {
                          level: 'over_hard',
                          timeZone: 'America/Los_Angeles',
                          daily: { level: 'over_hard', resetsAt: '2026-11-08T08:00:00.000Z' },
                        } as never,
                      }
                    : {},
              ),
            ],
          };
        },
      }),
    });
  /** The daemon after a restart looks at its stops: the ladder of THIS subsystem, for as long as a first question takes. */
  const pass = async (subsystem: ReturnType<typeof mount>, ms = FIRST_QUESTION_MS): Promise<void> => {
    const disarm = subsystem.arm();
    try {
      for (let elapsed = 0; elapsed < ms; elapsed += TICK) {
        await fake.clock.advance(TICK);
        for (let turn = 0; turn < 4; turn += 1) await Bun.sleep(2);
      }
    } finally {
      disarm();
    }
  };
  return { ...fake, ferrets, asks, store, conversation, mount, seed, pass };
}

describe('reboot revival through the Warden subsystem', () => {
  test('should revive only a proven prior live launch and never double revive on another daemon restart', async () => {
    const w = world();
    await w.seed;
    await w.mount().run(false);
    await w.mount().run(false);
    expect(w.ferrets.resumes.map(row => row.ferret)).toEqual([ferretId('dead')]);
    expect(w.ferrets.resumes[0]?.message).toContain('the machine restarted');
  });

  for (const actor of [
    { kind: 'owner' },
    { kind: 'ferret', id: ferretId('lead') },
    { kind: 'ferret', id: ferretId('dead') },
  ] satisfies CauseActor[])
    test(`should preserve a last stop by ${JSON.stringify(actor)}`, async () => {
      const w = world({ evidence: { kind: 'read', causes: [launch, { ...launch, act: 'stop', actor }] } });
      await w.seed;
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
    });

  for (const evidence of [
    { kind: 'absent' },
    { kind: 'unavailable' },
    { kind: 'damaged', causes: [launch], unreadable: 1 },
  ] satisfies FerretCausesRead[])
    test(`should refuse ${evidence.kind} evidence through FerretsApi`, async () => {
      const w = world({ evidence });
      await w.seed;
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
    });

  for (const budget of ['over', 'unreadable'] as const)
    test(`should refuse a ${budget} spend cap before starting anything`, async () => {
      const w = world({ budget });
      await w.seed;
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
    });

  test('should refuse while a person holds the ferret', async () => {
    const w = world({ held: true });
    await w.seed;
    await w.mount().run(false);
    expect(w.ferrets.resumes).toEqual([]);
  });

  for (const kind of ['question', 'proposal'] as const)
    test(`should preserve an open ${kind} on the stopped ferret`, async () => {
      const w = world();
      if (kind === 'question') await askQuestion(w.store, 'dead');
      else
        await w.asks.raise(
          {
            kind: 'permission',
            title: 'Move it?',
            why: 'an open move proposal',
            about: { kind: 'ferret', ref: 'dead' },
            raisedBy: 'daemon',
          },
          { requestId: 'move-pending' },
        );
      await w.seed;
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
      const open = await w.asks.find({ in: 'ferret:dead', state: ['open'] });
      expect(open.rows.some(row => row.type === (kind === 'question' ? 'yesno' : 'permission'))).toBe(true);
    });

  test('starts one again whose watch waits for a yes: that question is about the task, and only stands in its chat', async () => {
    const w = world();
    const id = await w.asks.raise(
      {
        kind: 'reply',
        title: 'May the watch start?',
        why: 'It looks at the pond each morning.',
        about: { kind: 'task', ref: 'F1' },
        raisedBy: 'daemon',
      },
      { requestId: 'watch-waits' },
    );
    Object.assign(w.store.asks.get(id as never)?.full ?? {}, { chat: 'dead' });
    await w.seed;
    expect((await w.asks.find({ in: 'ferret:dead', state: ['open'] })).rows.map(row => row.id)).toEqual([id as never]);
    await w.mount().run(false);
    expect(w.ferrets.resumes.map(resumed => String(resumed.ferret))).toEqual(['dead']);
  });
});

const call = (id: string, command: string, tool = 'Bash'): TranscriptEvent => ({
  kind: 'tool-call',
  role: 'assistant',
  messageId: `message-${id}`,
  call: { id, name: tool, input: { command } },
});
const result = (callId: string): TranscriptEvent => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId, content: 'done', isError: false },
});
const prior = [call('prior', 'read', 'Read'), result('prior')];

describe('the command cut off by a reboot, through the real pending-call reader', () => {
  test('should tell only the revived ferret the masked command, with an instruction to check its effects', async () => {
    const w = world({ redact: text => text.replaceAll('canary-value', '[masked]') });
    w.conversation.setEvents(ferretId('dead'), [
      ...prior,
      call('build', 'build --token canary-value\nprintf private-script-body'),
    ]);
    await w.seed;
    await w.mount().run(false);
    const message = w.ferrets.resumes[0]?.message;
    expect(message).toContain('A shell call to build was open');
    expect(message).not.toContain('--token');
    expect(message).not.toContain('[masked]');
    expect(message).toContain('check what it already changed');
    expect(message).not.toContain('canary-value');
    expect(JSON.stringify([w.logged, w.published, await w.asks.find({ state: ['open'] })])).not.toContain(
      'canary-value',
    );
    expect((await w.conversation.sends(ferretId('dead'))).sends).toEqual([]);
  });

  for (const events of [
    [...prior, call('done', 'build'), result('done')],
    [...prior, call('read', 'read', 'Read')],
    [...prior, call('blank', '  ')],
    [
      ...prior,
      {
        kind: 'tool-call',
        role: 'assistant',
        call: { id: 'codex', name: 'Bash', input: { command: 'build private-codex-argument' } },
      } satisfies TranscriptEvent,
    ],
  ])
    test('should say nothing when no open shell command is proved: ' + JSON.stringify(events.at(-1)), async () => {
      const w = world();
      w.conversation.setEvents(ferretId('dead'), events);
      await w.seed;
      await w.mount().run(false);
      expect(w.ferrets.resumes).toHaveLength(1);
      expect(w.ferrets.resumes[0]?.message).not.toContain('cut off');
    });

  test('should omit a command whose mask fails and still revive safely', async () => {
    const w = world({
      redact: text => {
        if (text.includes('canary-value')) throw new Error('redactor failed');
        return text;
      },
    });
    w.conversation.setEvents(ferretId('dead'), [...prior, call('build', 'build canary-value')]);
    await w.seed;
    await w.mount().run(false);
    expect(w.ferrets.resumes).toHaveLength(1);
    expect(w.ferrets.resumes[0]?.message).not.toContain('canary-value');
    expect(w.ferrets.resumes[0]?.message).not.toContain('cut off');
  });

  test('should recheck the stop after reading the interrupted command', async () => {
    const w = world();
    w.conversation.pendingToolUse = async () => {
      w.ferrets.setCauses(ferretId('dead'), { kind: 'read', causes: [{ ...launch, act: 'stop' }] });
      return { toolUseId: 'build', tool: 'Bash', input: { command: 'build' } };
    };
    await w.seed;
    await w.mount().run(false);
    expect(w.ferrets.resumes).toEqual([]);
  });
});

test('a spend hold survives a daemon restart and releases after the short candidate window', async () => {
  const options: { budget?: 'over' | 'unreadable' } = { budget: 'over' };
  const w = world(options);
  await w.seed;
  await w.mount().run(false);
  expect(w.ferrets.resumes).toHaveLength(0);
  options.budget = undefined;
  await w.clock.advance(3_600_000);
  await w.mount().run(false);
  await w.mount().run(false);
  expect(w.ferrets.resumes).toHaveLength(1);
});

test('a stopped lead sends the reboot refusal to the next live lead, once across another daemon restart', async () => {
  const w = world({ budget: 'over' });
  await w.seed;
  w.ferrets.add({ id: ferretId('top'), mode: 'auto', state: 'working' });
  w.ferrets.add({ id: ferretId('boss'), parent: ferretId('top'), mode: 'auto', state: 'stopped' });
  w.ferrets.add({
    id: ferretId('dead'),
    parent: ferretId('boss'),
    mode: 'auto',
    runtime: 'work-wrapper',
    state: 'stopped',
    stateAt: at,
    cause: { kind: 'terminal_gone' },
  });
  await w.mount().run(false);
  await Bun.sleep(20);
  const restarted = w.mount();
  await restarted.run(false);
  await Bun.sleep(20);
  await w.pass(restarted);
  expect((await w.conversation.sends(ferretId('boss'))).sends).toHaveLength(0);
  expect((await w.conversation.sends(ferretId('top'))).sends).toHaveLength(1);
  expect(w.ferrets.resumes).toHaveLength(0);
});

for (const hasLead of [true, false])
  test('a definite boot launch refusal is told once across restart, live lead=' + hasLead, async () => {
    const w = world();
    await w.seed;
    if (hasLead) {
      w.ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
      w.ferrets.add({
        id: ferretId('dead'),
        parent: ferretId('boss'),
        mode: 'auto',
        runtime: 'work-wrapper',
        state: 'stopped',
        stateAt: at,
        cause: { kind: 'terminal_gone' },
      });
    }
    let attempts = 0;
    w.ferrets.resume = async () => {
      attempts++;
      return { ok: false, error: { code: 'failed', reason: 'its work folder is missing' } };
    };
    await w.mount().run(false);
    await Bun.sleep(20);
    const restarted = w.mount();
    await restarted.run(false);
    await Bun.sleep(20);
    await w.pass(restarted);
    expect(attempts).toBe(1);
    if (hasLead) {
      const sent = (await w.conversation.sends(ferretId('boss'))).sends;
      expect(sent).toHaveLength(1);
      expect(sent[0]?.message).toContain('machine restarted');
      expect(sent[0]?.message).toContain('its work folder is missing');
      expect(sent[0]?.message).toContain('fy resume dead');
    } else {
      const open = (await w.asks.find({ state: ['open'] })).rows;
      expect(open).toHaveLength(1);
      expect(JSON.stringify(await Promise.all(open.map(row => w.asks.show(row.id))))).toContain(
        'its work folder is missing',
      );
    }
  });

test('the lead is told when the budget is back in the zone a device reported, else the budget’s own zone', async () => {
  const told = async (reportedZone: string | undefined) => {
    const w = world({ budget: 'over-daily', ...(reportedZone === undefined ? {} : { reportedZone }) });
    await w.seed;
    w.ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
    w.ferrets.add({
      id: ferretId('dead'),
      parent: ferretId('boss'),
      mode: 'auto',
      runtime: 'work-wrapper',
      state: 'stopped',
      stateAt: at,
      cause: { kind: 'terminal_gone' },
    });
    const subsystem = w.mount();
    await subsystem.run(false);
    await Bun.sleep(20);
    await w.pass(subsystem);
    return (await w.conversation.sends(ferretId('boss'))).sends.map(row => row.message).join('\n');
  };

  expect(await told('Asia/Singapore')).toContain('which resets at Sun 4:00 PM GMT+8');
  expect(await told(undefined)).toContain('which resets at Sun 12:00 AM PST');
});

test('a prior budget-hold notice never silences a later definite launch refusal', async () => {
  const options: { budget?: 'over' | 'unreadable' } = { budget: 'over' };
  const w = world(options);
  await w.seed;
  w.ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  w.ferrets.add({
    id: ferretId('dead'),
    parent: ferretId('boss'),
    mode: 'auto',
    runtime: 'work-wrapper',
    state: 'stopped',
    stateAt: at,
    cause: { kind: 'terminal_gone' },
  });
  const held = w.mount();
  await held.run(false);
  await Bun.sleep(20);
  await w.pass(held);
  options.budget = undefined;
  w.ferrets.resume = async () => ({ ok: false, error: { code: 'failed', reason: 'its work folder is missing' } });
  await w.mount().run(false);
  await Bun.sleep(20);
  const restarted = w.mount();
  await restarted.run(false);
  await Bun.sleep(20);
  await w.pass(restarted);
  const sent = (await w.conversation.sends(ferretId('boss'))).sends;
  expect(sent.filter(row => row.message.includes('its start was refused'))).toHaveLength(1);
  expect(sent.at(-1)?.message).toContain('was running when the machine restarted');
  expect(sent.at(-1)?.message).toContain('fy resume dead');
});

test('a damaged boot ledger lists one quiet fault while an ordinary same-boot crash still revives', async () => {
  const w = world({ evidence: { kind: 'read', causes: [{ ...launch, bootId: 'boot-2' }] } });
  await w.seed;
  const state = w.kernel.state as ReturnType<typeof import('../support/kernel.ts').wardenState>;
  const { WARDEN_BOOT_RECOVERY } = await import('../../contract/boot-recovery.ts');
  state.folder.plant(WARDEN_BOOT_RECOVERY, '{damaged');
  const subsystem = w.mount();
  await subsystem.run(false);
  await subsystem.run(false);
  expect(w.ferrets.resumes).toHaveLength(1);
  const notices = (await w.asks.find({ state: ['open'] })).rows;
  expect(notices.filter(row => JSON.stringify(row).includes('cannot read its restart notes'))).toHaveLength(1);
  expect(JSON.stringify(notices)).toContain('Some ferrets may stay stopped after a restart. Have a look at them.');
  const shown = await Promise.all(notices.map(async row => await w.asks.show(row.id as never)));
  expect(JSON.stringify(shown)).toContain(
    'The Warden cannot bring back the ferrets from its notes until it can read them.',
  );
  expect(JSON.stringify(notices)).not.toContain('Restart recovery is paused');
  expect(w.logged.filter(row => row.includes('fleet.warden_boot_recovery_unreadable'))).toHaveLength(1);
});

for (const roster of ['incomplete', 'missing', 'throwing', 'complete'] as const)
  test(`undefined Ferrets read with ${roster} roster is reconciled only with positive absence`, async () => {
    const w = world();
    await w.seed;
    const original = w.ferrets.get.bind(w.ferrets);
    w.ferrets.get = async () => undefined;
    Object.assign(w.ferrets, {
      rosterComplete:
        roster === 'missing'
          ? undefined
          : () => {
              if (roster === 'throwing') throw new Error('roster unavailable');
              return roster === 'complete';
            },
    });
    const { WARDEN_BOOT_RECOVERY } = await import('../../contract/boot-recovery.ts');
    const subsystem = w.mount();
    await subsystem.run(false);
    expect(w.ferrets.resumes).toEqual([]);
    const read = await w.kernel.state.read(WARDEN_BOOT_RECOVERY);
    expect(read.ok && read.value?.owed.length).toBe(roster === 'complete' ? 0 : 1);
    w.ferrets.get = original;
    Object.assign(w.ferrets, { rosterComplete: () => true });
    await subsystem.run(false);
    expect(w.ferrets.resumes).toHaveLength(roster === 'complete' ? 0 : 1);
  });

describe('the boot recovery rows on the state file', () => {
  const ask = (ferret: string) => ({
    ask: 'runtime' as const,
    ferret: ferretId(ferret),
    harness: 'claude-code' as const,
    runtime: 'work-wrapper',
  });

  test('a change to one ferret’s row leaves every other row as it was', async () => {
    const { kernel } = fakeKernel({ config: wardenConfig(), start: new Date(NOW).toISOString() });
    const rows = new StateBootRecovery(kernel.state, kernel.clock);
    expect((await rows.take(ask('one'), true, at, 'boot-2')).allow).toBe(false);
    expect((await rows.take(ask('two'), true, at, 'boot-2')).allow).toBe(false);
    const [one, two] = await rows.owed();
    expect(await rows.change(two!, 'starting')).toBe(true);
    expect(await rows.owed()).toEqual([one!, { ...two!, phase: 'starting' }]);
  });

  test('a start refused at the call because the internet went puts only that row back from starting to owed', async () => {
    const { kernel } = fakeKernel({ config: wardenConfig(), start: new Date(NOW).toISOString() });
    const rows = new StateBootRecovery(kernel.state, kernel.clock);
    expect((await rows.take(ask('one'), true, at, 'boot-2')).allow).toBe(false);
    expect((await rows.take(ask('two'), true, at, 'boot-2')).allow).toBe(false);
    const [one, two] = await rows.owed();
    expect(await rows.reopen(two!)).toBe(false);
    expect(await rows.change(two!, 'starting')).toBe(true);
    expect(await rows.change(one!, 'starting')).toBe(true);
    expect(await rows.reopen(two!)).toBe(true);
    expect(await rows.owed()).toEqual([{ ...one!, phase: 'starting' }, two!]);
  });

  test('a machine that cannot name its boot leaves the ferret to core and writes no row', async () => {
    const { kernel } = fakeKernel({ config: wardenConfig(), start: new Date(NOW).toISOString() });
    for (const bootId of [undefined, 'unknown']) {
      const rows = new StateBootRecovery(kernel.state, kernel.clock);
      expect(await rows.take(ask('one'), true, at, bootId)).toEqual({ allow: true });
      expect(await rows.owed()).toEqual([]);
    }
  });
});
