import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { StartRequest } from '../../../../contract/index.ts';
import { PERSON_ORIGIN, type FerretDetails, type FerretRecord } from '../../../../contract/index.ts';
import type { HostHeld, HostStartAnswerWire, HostStartRequest } from '../../../../contract/tail/start-wire.ts';
import {
  createMachineFerrets,
  LINKED_INSTRUCTIONS,
  type MachineFerrets,
} from '../../../../daemon/lib/remote/machine-ferrets.ts';
import type { RemoteOutcome } from '../../../../daemon/lib/remote/index.ts';
import { mintLinkedAuthority } from '../../../../daemon/lib/ferrets/linked-authority.ts';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { fixture } from '../../../support/daemon/last-snapshot-stop-fixture.ts';

/** What the route admits an owner's start with: the authority to run it on a linked machine. */
const LINKED = mintLinkedAuthority(ownerStanding('ui'));
const ADMITTED = LINKED === undefined ? {} : { linked: LINKED };

const CONVERSATION = '0f0e3b4a-1111-4222-8333-944445555666';

/**
 * The linked machine acts over the REAL service writers (the fixture's service, its registry and its saves), with the host
 * played: what it answers a start, what it holds, what a stop came to, and whether it is up.
 */
function rig() {
  const f = fixture();
  // The fixture's own ferret is out of the way: every ferret here is one these acts made.
  const fresh = 'mw7bp88g-aaaa0001' as never;
  f.ports.newId = () => fresh;
  const host = {
    up: true,
    held: { ledger: 'L1', launches: [] } as HostHeld | undefined,
    answer: { answer: 'running' } as HostStartAnswerWire | (() => Promise<HostStartAnswerWire>),
    stop: { outcome: 'done' } as RemoteOutcome,
    auditFails: false,
    upAfterEnsure: undefined as boolean | undefined,
  };
  const sent: HostStartRequest[] = [];
  const bounds: unknown[] = [];
  const asked: string[] = [];
  const audits: AuditDraft[] = [];
  const said: string[] = [];
  const details = new Map<string, FerretDetails>();
  const causes: string[] = [];
  let ticks: (() => void) | undefined;
  let cancelled = 0;
  let armed = 0;
  f.ports.saveDetails = async (ferret, next) => void details.set(ferret, next);
  f.ports.causes = {
    begin: async (ferret: string, act: string) => void causes.push(`${act} ${ferret}`),
    stopped: async () => true,
  } as never;
  let machines!: MachineFerrets;
  f.service.bindRemote(seat => {
    machines = createMachineFerrets({
      seat,
      bus: {
        start: async (_host, request) => {
          asked.push('start');
          sent.push(request);
          return typeof host.answer === 'function' ? await host.answer() : host.answer;
        },
        held: async () => {
          asked.push('held');
          return host.held;
        },
      },
      stop: async (ferret, how, bound) => {
        bounds.push(bound);
        asked.push(`stop ${ferret} ${how}`);
        return host.stop;
      },
      ensure: async () => {
        // A host no ferret names yet becomes known up only once it is asked for: the first start on a fresh machine.
        asked.push('ensure');
        host.up = host.upAfterEnsure ?? host.up;
      },
      up: () => host.up,
      records: {
        get: ferret => f.registry.get(ferret),
        linked: () =>
          f.registry.list().flatMap(row => (row.machine === undefined ? [] : (f.registry.get(row.id) ?? []))),
        detailsOf: ferret => f.registry.detailsOf(ferret),
      },
      clock: {
        every: (_ms, tick) => {
          armed += 1;
          ticks = tick;
          return () => {
            cancelled += 1;
          };
        },
      },
      conversationId: () => CONVERSATION,
      audit: async draft => {
        if (host.auditFails) throw new Error('disk full');
        audits.push(draft);
      },
      say: line => said.push(line),
    });
    return { start: machines.start, end: machines.end } as never;
  });
  const wanted: StartRequest = {
    machine: 'h1',
    folder: 'work',
    by: 'owner',
    prompt: 'Fix the test.',
    options: { model: 'sonnet', effort: 'high', mode: 'interactive', title: 'Fix it' },
  };
  const record = () => f.registry.get(fresh) as FerretRecord;
  return {
    f,
    host,
    machines,
    sent,
    bounds,
    asked,
    audits,
    said,
    details,
    causes,
    id: fresh,
    wanted,
    record,
    tick: () => ticks?.(),
    cancelled: () => cancelled,
    armed: () => armed,
    notice: () => f.registry.detailsOf(fresh)?.notice,
    start: (more: Partial<StartRequest> = {}) => f.service.start({ ...wanted, ...more }, PERSON_ORIGIN, ADMITTED),
  };
}

/** A start the host has not answered yet, and the way to answer it. */
function held(world: ReturnType<typeof rig>) {
  let answer!: (value: HostStartAnswerWire) => void;
  const waiting = new Promise<HostStartAnswerWire>(resolve => {
    answer = resolve;
  });
  world.host.answer = async () => await waiting;
  return answer;
}

const settled = async () => await new Promise<void>(resolve => setTimeout(resolve, 5));

describe('a start on a linked machine', () => {
  test('makes the machine known before it asks whether it is reachable: the first start on a fresh host', async () => {
    const world = rig();
    world.host.up = false;
    world.host.upAfterEnsure = true;
    expect(await world.start()).toEqual({ ok: true, value: world.id });
    expect(world.asked.slice(0, 2)).toEqual(['ensure', 'held']);
  });

  test('is made under the id the start gate reserved, in the record and in the host request, so a retry finds it', async () => {
    const world = rig();
    const reserved = 'mw7bp88g-reserved1' as never;
    expect(await world.f.service.start(world.wanted, PERSON_ORIGIN, { ...ADMITTED, ferret: reserved })).toEqual({
      ok: true,
      value: reserved,
    });
    expect(world.sent.map(request => request.ferretId)).toEqual([reserved]);
    expect(world.f.registry.get(reserved)?.machine).toBe('h1');
    expect(world.f.registry.get(world.id)).toBeUndefined();
  });

  test('never takes the id of a ferret that already exists: nothing is sent', async () => {
    const world = rig();
    const taken = world.f.registry.get(world.f.id) ? world.f.id : ('none' as never);
    const result = await world.f.service.start(world.wanted, PERSON_ORIGIN, { ...ADMITTED, ferret: taken });
    expect(result.ok).toBe(false);
    expect(world.sent).toEqual([]);
  });

  test('writes a ferret with no folder here, sends named choices only, and records it working', async () => {
    const world = rig();
    expect(await world.start()).toEqual({ ok: true, value: world.id });
    expect(world.sent).toEqual([
      {
        ferretId: world.id,
        ledger: 'L1',
        launch: 1,
        harness: 'claude-code',
        login: 'host',
        folder: 'work',
        model: 'sonnet',
        effort: 'high',
        mode: 'interactive',
        instructions: LINKED_INSTRUCTIONS,
        prompt: 'Fix the test.',
        conversation: { kind: 'new', id: CONVERSATION },
      },
    ]);
    expect(world.record()).toMatchObject({
      machine: 'h1',
      machineFolder: 'work',
      machineLedger: 'L1',
      harnessConversation: CONVERSATION,
      state: 'working',
      birth: 'person',
      mode: 'interactive',
      role: 'lead',
      runner: 'tmux',
    });
    expect('folder' in world.record()).toBe(false);
    expect(world.details.get(world.id)).toEqual({
      notice: 'reported by machine h1, and not confirmed here',
      options: { mode: 'interactive', model: 'sonnet', effort: 'high' },
      title: 'Fix it',
      titleSource: 'owner',
    });
    expect(world.causes).toEqual([`start ${world.id}`]);
    expect(world.audits).toEqual([
      {
        event: 'ferret.linked-start' as never,
        actor: { kind: 'host' },
        cause: 'daemon',
        subject: world.id,
        outcome: 'succeeded',
        detail: { machine: 'h1', harness: 'claude-code', folder: 'work' },
      },
    ]);
  });

  test('with nothing but a folder it is an auto ferret of the default harness, with no first message', async () => {
    const world = rig();
    await world.f.service.start({ machine: 'h1', folder: 'work', by: 'owner', prompt: '' }, PERSON_ORIGIN, ADMITTED);
    expect(world.sent[0]).toMatchObject({ harness: 'claude-code', mode: 'auto' });
    expect(world.sent[0]).not.toHaveProperty('prompt');
    expect(world.sent[0]).not.toHaveProperty('model');
    expect(world.record().mode).toBe('auto');
    expect(world.details.get(world.id)).toEqual({
      notice: 'reported by machine h1, and not confirmed here',
      options: { mode: 'auto' },
    });
  });

  test('is a person’s only: a ferret, a plugin, or the daemon itself starts nothing there', async () => {
    const world = rig();
    for (const [by, origin] of [
      ['ferret', PERSON_ORIGIN],
      ['pack', PERSON_ORIGIN],
      ['owner', { kind: 'agent' }],
      ['owner', { kind: 'daemon' }],
    ] as const)
      expect(await world.f.service.start({ ...world.wanted, by }, origin, ADMITTED)).toEqual({
        ok: false,
        error: { code: 'refused', reason: 'only a person can start a ferret on another machine' },
      });
    expect(world.asked).toEqual([]);
    expect(world.record()).toBeUndefined();
  });

  test('refuses what a linked machine cannot take, by name, before anything is asked or written', async () => {
    const world = rig();
    for (const [more, named] of [
      [{ runtime: 'work' }, 'runtime'],
      [{ login: 'me' }, 'login'],
      [{ workFolder: '/x' }, 'work folder'],
      [{ harnessConversation: 'abc' }, 'past conversation'],
      [{ options: { secureBrowser: true } }, 'secureBrowser'],
    ] as const)
      expect(await world.start(more as Partial<StartRequest>)).toEqual({
        ok: false,
        error: { code: 'refused', reason: `a ferret on another machine cannot take a ${named}; nothing was started` },
      });
    expect(world.asked).toEqual([]);
  });

  test('an unreachable machine, one that cannot say what it holds, or a value it would not take: nothing is written', async () => {
    const world = rig();
    const refusal = async (more: Partial<StartRequest> = {}) => {
      const result = await world.start(more);
      return result.ok ? 'started' : result.error.reason;
    };
    world.host.up = false;
    expect(await refusal()).toBe('that machine is not reachable now; nothing was started');
    world.host.up = true;
    for (const held of [undefined, { ledger: null, launches: null }]) {
      world.host.held = held;
      expect(await refusal()).toBe('that machine cannot say what it already runs; nothing was started');
    }
    world.host.held = { ledger: 'L1', launches: [] };
    expect(await refusal({ folder: '/srv/work' })).toBe('that machine cannot take this folder; nothing was started');
    expect(await refusal({ options: { model: '--help' } })).toBe(
      'that machine cannot take this model; nothing was started',
    );
    expect(world.record()).toBeUndefined();
    expect(world.asked).not.toContain('start');
  });

  test('a refusal of the host ends the ferret with its sentence, and the person is told', async () => {
    const world = rig();
    world.host.answer = { answer: 'refused', reason: 'work is not allowed on this machine' };
    expect(await world.start()).toEqual({
      ok: false,
      error: { code: 'refused', reason: 'work is not allowed on this machine' },
    });
    expect(world.record()).toMatchObject({
      state: 'stopped',
      cause: {
        kind: 'start_failed',
        explained: 'work is not allowed on this machine (reported by machine h1, and not confirmed here)',
      },
    });
    expect(world.audits[0]?.outcome).toBe('refused');
  });

  test('a host that cannot run ferrets ends it too, and one that says it already ended', async () => {
    const world = rig();
    world.host.answer = { answer: 'not-available' };
    expect(await world.start()).toEqual({
      ok: false,
      error: { code: 'refused', reason: 'that machine cannot run ferrets' },
    });
    expect(world.record().state).toBe('stopped');

    const other = rig();
    other.host.answer = { answer: 'stopped' };
    expect(await other.start()).toEqual({ ok: true, value: other.id });
    expect(other.record()).toMatchObject({
      state: 'stopped',
      cause: {
        kind: 'start_failed',
        explained: 'it had already ended on that machine (reported by machine h1, and not confirmed here)',
      },
    });
  });

  test('no answer leaves it starting, says so on the ferret, and sends nothing again', async () => {
    const world = rig();
    world.host.answer = { answer: 'unknown' };
    expect(await world.start()).toEqual({ ok: true, value: world.id });
    expect(world.record().state).toBe('starting');
    expect(world.notice()).toContain('nothing is started twice');
    expect(world.audits[0]?.outcome).toBe('failed');
    await world.machines.look('h1');
    expect(world.asked.filter(each => each === 'start')).toHaveLength(1);
  });

  test('a send that throws is no answer either', async () => {
    const world = rig();
    world.host.answer = async () => {
      throw new Error('link gone');
    };
    expect(await world.start()).toEqual({ ok: true, value: world.id });
    expect(world.record().state).toBe('starting');
  });

  test('says on the ferret what became of the first message when it is not known to have arrived', async () => {
    for (const [prompt, words] of [
      ['not-typed', 'was NOT typed'],
      ['unknown', 'may or may not have been typed'],
    ] as const) {
      const world = rig();
      world.host.answer = { answer: 'running', prompt };
      await world.start();
      expect(world.record().state).toBe('working');
      expect(world.notice()).toContain(words);
      expect(world.notice()).toMatch(/\(reported by machine h1, and not confirmed here\)$/);
    }
  });

  test('a cause that cannot be written stops it before the ferret exists', async () => {
    const world = rig();
    world.f.ports.causes = { begin: async () => 'the cause could not be kept' } as never;
    await expect(world.start()).rejects.toThrow('the cause could not be kept');
    expect(world.record()).toBeUndefined();
    expect(world.asked).not.toContain('start');
  });

  test('an audit row that cannot be written is said, and undoes nothing', async () => {
    const world = rig();
    world.host.auditFails = true;
    expect(await world.start()).toEqual({ ok: true, value: world.id });
    expect(world.said).toEqual([`remote: ferret ${world.id}: the audit row could not be written`]);
  });

  test('a name that is held is refused', async () => {
    const world = rig();
    await world.start({ name: 'moss' });
    world.f.ports.newId = () => 'mw7bp88g-aaaa0002' as never;
    const second = await world.start({ name: 'moss' });
    expect(second.ok).toBe(false);
  });
});

describe('a stop while the start is not answered', () => {
  test('goes out after the start, settles the ferret, and a late answer never brings it back', async () => {
    const world = rig();
    const answer = held(world);
    const started = world.start();
    await settled();
    await world.f.service.stop(world.id, 'now');
    expect(world.asked).toEqual(['ensure', 'held', 'start', `stop ${world.id} now`]);
    expect(world.record().state).toBe('stopped');
    answer({ answer: 'running' });
    expect(await started).toEqual({ ok: true, value: world.id });
    expect(world.record().state).toBe('stopped');
  });

  test('a ferret not yet answered for is not judged by what the host holds', async () => {
    const world = rig();
    const answer = held(world);
    const started = world.start();
    await settled();
    await world.machines.look('h1');
    expect(world.record().state).toBe('starting');
    answer({ answer: 'running' });
    await started;
  });
});

describe('what the host holds settles the record', () => {
  /** A ferret left `starting` by a start that was never answered. */
  async function unanswered(prompt?: string) {
    const world = rig();
    world.host.answer = { answer: 'unknown' };
    await world.start(prompt === undefined ? {} : { prompt });
    const holds = async (state: 'starting' | 'running' | 'stopped' | 'failed', more = {}) => {
      world.host.held = { ledger: 'L1', launches: [{ ferretId: world.id, launch: 1, state, ...more }] };
      await world.machines.look('h1');
    };
    return { ...world, holds };
  }

  test('running: working, and the notice of the unanswered start is replaced by what is known', async () => {
    const world = await unanswered();
    await world.holds('running', { prompt: 'unknown' });
    expect(world.record().state).toBe('working');
    expect(world.notice()).toContain('may or may not have been typed');

    const typed = await unanswered();
    await typed.holds('running');
    // What the machine says of its own ferret is shown as its word, never as proved.
    expect(typed.notice()).toBe('reported by machine h1, and not confirmed here');
  });

  test('still starting there: nothing changes', async () => {
    const world = await unanswered();
    await world.holds('starting');
    expect(world.record().state).toBe('starting');
  });

  test('stopped or failed there: ended here', async () => {
    const stopped = await unanswered();
    await stopped.holds('stopped');
    expect(stopped.record()).toMatchObject({
      state: 'stopped',
      cause: { explained: 'it ended on that machine (reported by machine h1, and not confirmed here)' },
    });

    const failed = await unanswered();
    await failed.holds('failed');
    expect(failed.record()).toMatchObject({
      state: 'stopped',
      cause: { explained: 'it did not start on that machine (reported by machine h1, and not confirmed here)' },
    });
  });

  test('not listed by the SAME ledger: it is no longer running', async () => {
    const world = await unanswered();
    world.host.held = { ledger: 'L1', launches: [] };
    await world.machines.look('h1');
    expect(world.record()).toMatchObject({ state: 'stopped', cause: { kind: 'start_failed' } });
  });

  test('a ferret that was running and is not listed ended', async () => {
    const world = rig();
    await world.start();
    await world.machines.look('h1');
    expect(world.record()).toMatchObject({ state: 'stopped', cause: { kind: 'terminal_gone' } });
  });

  test('not listed by ANOTHER ledger, an unreadable ledger, or no answer: nothing can be told', async () => {
    for (const held of [{ ledger: 'L2', launches: [] }, { ledger: null, launches: null }, undefined]) {
      const world = await unanswered();
      world.host.held = held;
      await world.machines.look('h1');
      expect(world.record().state).toBe('starting');
    }
  });

  test('asks nothing for a machine with no ferret still to hear of, and one look at a time', async () => {
    const world = rig();
    await world.machines.look('h1');
    expect(world.asked).toEqual([]);
    await world.start();
    world.asked.length = 0;
    await Promise.all([world.machines.look('h1'), world.machines.look('h1')]);
    expect(world.asked).toEqual(['held']);
  });

  test('looks every ten seconds at the machines that are up, and stops by itself when no ferret is left to hear of', async () => {
    const world = rig();
    world.machines.watch();
    expect(world.armed()).toBe(0);
    world.host.answer = { answer: 'unknown' };
    await world.start();
    world.machines.watch();
    expect(world.armed()).toBe(1);
    world.asked.length = 0;
    world.host.up = false;
    world.tick();
    await settled();
    expect(world.asked).toEqual([]);
    world.host.up = true;
    world.host.held = { ledger: 'L1', launches: [{ ferretId: world.id, launch: 1, state: 'running' }] };
    world.tick();
    await settled();
    expect(world.record().state).toBe('working');
    world.host.held = { ledger: 'L1', launches: [{ ferretId: world.id, launch: 1, state: 'stopped' }] };
    world.tick();
    await settled();
    expect(world.record().state).toBe('stopped');
    expect(world.cancelled()).toBe(0);
    world.tick();
    expect(world.cancelled()).toBe(1);
  });

  test('closing cancels the look, once', async () => {
    const world = rig();
    world.host.answer = { answer: 'unknown' };
    await world.start();
    world.machines.close();
    world.machines.close();
    expect(world.cancelled()).toBe(1);
  });

  test('a look that cannot write is said, not thrown away', async () => {
    const world = rig();
    world.host.answer = { answer: 'unknown' };
    await world.start();
    world.f.ports.save = async () => {
      throw new Error('disk full');
    };
    world.host.held = { ledger: 'L1', launches: [] };
    world.tick();
    await settled();
    expect(world.said).toContain('remote: host h1: its ferrets could not be brought up to date');
  });
});

describe('a stop the machine refuses', () => {
  const NEVER_HEARD = { outcome: 'refused', reason: 'this machine did not start that ferret' } as const;

  async function running() {
    const world = rig();
    await world.start();
    world.host.stop = NEVER_HEARD;
    return world;
  }

  test('is done all the same when the same ledger shows nothing of it runs', async () => {
    const world = await running();
    await world.f.service.stop(world.id, 'now');
    expect(world.record().state).toBe('stopped');
    expect(world.audits.at(-1)).toMatchObject({ event: 'ferret.linked-stop', outcome: 'succeeded' });
  });

  test('names the ledger and the launch it started on, so the host stops that and nothing else', async () => {
    const world = await running();
    await world.machines.end(world.record(), 'now');
    expect(world.bounds).toEqual([{ ledger: 'L1', launch: 1 }]);
  });

  test('a record that never named a ledger asks nobody to stop anything', async () => {
    const world = await running();
    const { machineLedger: _none, ...bare } = world.record();
    expect((await world.machines.end(bare, 'now')).outcome).toBe('refused');
    expect(world.bounds).toEqual([]);
  });

  test('is done when the same ledger lists it as ended', async () => {
    const world = await running();
    world.host.held = { ledger: 'L1', launches: [{ ferretId: world.id, launch: 1, state: 'stopped' }] };
    expect(await world.machines.end(world.record(), 'now')).toEqual({ outcome: 'done' });
  });

  test('stands while it is listed as running there, or nothing can be read', async () => {
    const world = await running();
    world.host.held = { ledger: 'L1', launches: [{ ferretId: world.id, launch: 1, state: 'running' }] };
    expect(await world.machines.end(world.record(), 'now')).toEqual(NEVER_HEARD);
    world.host.held = undefined;
    expect(await world.machines.end(world.record(), 'now')).toEqual(NEVER_HEARD);
    expect(world.audits.at(-1)?.outcome).toBe('failed');
  });

  test('says the machine must be removed when its records were replaced', async () => {
    const world = await running();
    world.host.held = { ledger: 'L2', launches: [] };
    const outcome = await world.machines.end(world.record(), 'now');
    expect(outcome).toMatchObject({ outcome: 'refused' });
    expect((outcome as { reason: string }).reason).toContain('remove the machine to clear it');
  });
});

describe('a revoked machine', () => {
  test('its ferrets are settled, saying they may still run there; ended ones are left alone', async () => {
    const world = rig();
    await world.start();
    await world.machines.removed('h2');
    expect(world.record().state).toBe('working');
    await world.machines.removed('h1');
    const before = world.record();
    expect(before).toMatchObject({ state: 'stopped', cause: { kind: 'terminal_gone' } });
    expect((before.cause as { explained: string }).explained).toContain('it may run there');
    await world.machines.removed('h1');
    expect(world.record()).toBe(before);
  });
});
