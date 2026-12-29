import { describe, expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import type { AskMode, AutoSays, PermissionParams } from '../../contract/index.ts';
import type { SavedAsk } from '../../contract/run.ts';
import {
  AnswerNotWritten,
  AskDesk,
  AUTO_CANNOT_SAY,
  type AskDeskPorts,
  NOT_SURE_ARRIVED,
  WENT_ON_WITHOUT_YES,
} from '../../daemon/lib/ask-desk.ts';
import type { AskLine } from '../../daemon/lib/ask-line.ts';
import { EXTENSION_ASK_PREFIX } from '../../daemon/lib/extension.ts';
import { holdRequest } from '../../daemon/lib/permission.ts';
import type { SessionEvent } from '../../daemon/lib/session.ts';

const params = (tool: string, over: Partial<PermissionParams> = {}): PermissionParams =>
  ({
    sessionId: 's',
    toolCall: { toolCallId: tool, title: `Run ${tool}`, kind: 'execute', rawInput: { cmd: tool } },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ],
    ...over,
  }) as PermissionParams;

interface Rig {
  readonly desk: AskDesk;
  readonly ports: AskDeskPorts;
  /** Everything that happened, in order: a step (`step <event> <cards>`) or a word to the agent (`respond <id> ...`). */
  readonly log: string[];
  readonly steps: {
    readonly event: SessionEvent | undefined;
    readonly asks: readonly SavedAsk[];
    /** Whether the commit was made for the agent's line in hand itself (the place behind it goes with it). */
    readonly own: boolean | undefined;
  }[];
  readonly audits: string[];
  readonly state: {
    starting: boolean;
    exited: boolean;
    sessionId: string | undefined;
    permissions: AskMode;
    extensionsInFlight: number;
  };
  readonly fail: { step: boolean; hold: boolean };
  /** What the work rule says to a call now; `undefined`: it looks at none. */
  readonly rule: { says: ((asked: PermissionParams) => Promise<string | undefined> | undefined) | undefined };
  /** What Auto says of the next call, and which calls it was asked about. */
  readonly auto: { says: () => AutoSays | Promise<AutoSays>; readonly asked: string[] };
  /** How many times the step port was CALLED (before it waits for anything). */
  readonly calls: { step: number };
  /** While `on` is false the port writes nothing (a detach is letting go) and says so. */
  readonly written: { on: boolean };
  /** While set, a step (or the making of a card) waits for it: the disk (or the masker) is slow, and an act comes in meanwhile. */
  readonly gate: { step: Promise<void> | undefined; hold: Promise<void> | undefined };
}

const rig = (saved: readonly SavedAsk[] = []): Rig => {
  const log: string[] = [];
  const steps: Rig['steps'] = [];
  const audits: string[] = [];
  const state: Rig['state'] = {
    starting: false,
    exited: false,
    sessionId: 's',
    permissions: 'ask',
    extensionsInFlight: 0,
  };
  const fail = { step: false, hold: false };
  const rule: Rig['rule'] = { says: undefined };
  const auto: Rig['auto'] = { says: () => ({ goes: true }), asked: [] };
  const calls = { step: 0 };
  const written = { on: true };
  const gate: Rig['gate'] = { step: undefined, hold: undefined };
  const sink: Log = {
    debug: () => undefined,
    info: () => undefined,
    warn: (message: string) => void log.push(`warn ${message}`),
    error: () => undefined,
    child: () => sink,
  };
  const ports: AskDeskPorts = {
    step: async (event: SessionEvent | undefined, line: AskLine, own?: boolean) => {
      calls.step += 1;
      await gate.step;
      if (fail.step) throw new Error('disk');
      steps.push({ event, asks: line.all(), own });
      log.push(
        `step ${event?.t ?? 'line'} ${line
          .all()
          .map(ask => ask.request.requestId + (ask.answering ? '*' : ''))
          .join(',')}`,
      );
    },
    respond: (rpcId, result) => {
      log.push(`${written.on ? 'respond' : 'unwritten'} ${rpcId} ${JSON.stringify(result)}`);
      return written.on;
    },
    respondError: (rpcId, code) => {
      log.push(`${written.on ? 'error' : 'unwritten error'} ${rpcId} ${code}`);
      return written.on;
    },
    rule: asked => rule.says?.(asked),
    auto: toolCall => {
      auto.asked.push(toolCall.toolCallId);
      return auto.says();
    },
    hold: async (rpcId, asked, because) => {
      await gate.hold;
      if (fail.hold) throw new Error('masker');
      return holdRequest(
        rpcId,
        `card-${rpcId}`,
        asked,
        'fake-acp',
        text => text,
        `key-${asked.toolCall.toolCallId}`,
        because,
      );
    },
    now: () => ({ at: '2026-12-26T00:00:00.000Z', ...state }),
    audit: detail => void audits.push(detail.requestId),
    log: sink,
  };
  return { desk: new AskDesk(ports, saved), ports, log, steps, audits, state, fail, rule, auto, calls, written, gate };
};

const settle = async (desk: AskDesk): Promise<void> => {
  for (let round = 0; round < 3; round += 1) {
    await Bun.sleep(0);
    await desk.settled();
  }
};
const ask = async (rigged: Rig, rpc: number, tool = `t${rpc}`, over: Partial<PermissionParams> = {}): Promise<void> => {
  rigged.desk.request(rpc, 'session/request_permission', params(tool, over));
  await settle(rigged.desk);
};
const cancelled = '{"outcome":{"outcome":"cancelled"}}';
const selected = '{"outcome":{"outcome":"selected","optionId":"yes"}}';
/** Holds the steps (or the making of a card) until `release()`; `fail()` lets them fail instead. */
const hold = (r: Rig, what: 'step' | 'hold'): { release: () => void; fail: () => void } => {
  let release = (): void => undefined;
  let fail = (): void => undefined;
  r.gate[what] = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = () => reject(new Error('disk'));
  });
  return {
    release: () => {
      r.gate[what] = undefined;
      release();
    },
    fail: () => {
      r.gate[what] = undefined;
      fail();
    },
  };
};
const tick = async (): Promise<void> => {
  await Bun.sleep(5);
};

describe('the work rule is asked before anybody else', () => {
  const NO = 'Triage the wish first.';
  const refused = (outcome: string): string => `{"outcome":${outcome},"_meta":{"ferretry.dev":{"rule":"${NO}"}}}`;

  test.each(['ask', 'allow-once'] as const)(
    'a call it refuses gets the agent’s own no with our sentence (%s): no card, no yes',
    async mode => {
      const r = rig();
      r.state.permissions = mode;
      r.rule.says = async () => NO;
      await ask(r, 1);
      expect(r.log).toEqual([`respond 1 ${refused('{"outcome":"selected","optionId":"no"}')}`, 'step chose ']);
      expect(r.steps[0]).toMatchObject({ event: { t: 'chose', tool: 'Run t1', label: 'Deny', auto: true }, own: true });
      expect(r.desk.head).toBeUndefined();
    },
  );

  test('an agent that offers no refusal hears a cancel with the same sentence', async () => {
    const r = rig();
    r.rule.says = async () => NO;
    await ask(r, 1, 't1', { options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } as never);
    expect(r.log[0]).toBe(`respond 1 ${refused('{"outcome":"cancelled"}')}`);
  });

  test('with nothing to say the call goes its old way; one it does not look at is allowed in the same instant', async () => {
    const r = rig();
    r.state.permissions = 'allow-once';
    r.rule.says = async () => undefined;
    await ask(r, 1);
    expect(r.log[0]).toBe(`respond 1 ${selected}`);
    r.rule.says = () => undefined;
    void r.desk.request(2, 'session/request_permission', params('t2'));
    expect(r.log.at(-1)).toBe(`respond 2 ${selected}`);
  });

  test('the mode counts as it is AFTER the rule was read: an owner who asked to be asked meanwhile is asked', async () => {
    const r = rig();
    r.state.permissions = 'allow-once';
    r.rule.says = async () => {
      r.state.permissions = 'ask';
      return undefined;
    };
    await ask(r, 1);
    expect(r.desk.head?.requestId).toBe('card-1');
  });

  test('a Stop while it is read lets nothing out but a cancel, and an agent that ended hears nothing', async () => {
    for (const word of [NO, undefined]) {
      const r = rig();
      r.state.permissions = 'allow-once';
      let say = (_: string | undefined): void => undefined;
      r.rule.says = () => new Promise(resolve => (say = resolve));
      void r.desk.request(1, 'session/request_permission', params('t1'));
      r.desk.cancelAll();
      say(word);
      await settle(r.desk);
      expect(r.log).toEqual([`respond 1 ${cancelled}`, 'step closed ']);
    }
    const gone = rig();
    gone.rule.says = async () => {
      gone.state.exited = true;
      return NO;
    };
    await ask(gone, 1);
    expect(gone.log).toEqual([]);
  });

  test('a no that was not written is not recorded: the line is read again after the join', async () => {
    const r = rig();
    r.rule.says = async () => NO;
    r.written.on = false;
    await expect(r.desk.request(1, 'session/request_permission', params('t1'))).rejects.toBeInstanceOf(
      AnswerNotWritten,
    );
    expect(r.steps).toEqual([]);
  });

  test('a call an MCP App makes is a person’s own, and never asked about', async () => {
    const r = rig();
    r.state.extensionsInFlight = 1;
    r.rule.says = async () => NO;
    await ask(r, 1, `${EXTENSION_ASK_PREFIX}1`);
    expect(r.desk.head?.requestId).toBe('card-1');
  });
});

describe('a question comes in', () => {
  test('it becomes a card, and the step that records it carries the line', async () => {
    const r = rig();
    await ask(r, 1);
    expect(r.desk.head?.requestId).toBe('card-1');
    expect(r.steps.map(step => step.event?.t)).toEqual(['asked']);
    expect(r.steps[0]?.event).toMatchObject({ t: 'asked', tool: 'Run t1', labels: ['Allow', 'Deny'] });
    expect(r.steps[0]?.asks.map(open => open.request.requestId)).toEqual(['card-1']);
    expect(r.desk.all().map(open => open.forExtension)).toEqual([false]);
  });

  test('a second one lines up behind the first; the head stays the first', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    expect(r.desk.head?.requestId).toBe('card-1');
    expect(r.desk.all().map(open => open.request.requestId)).toEqual(['card-1', 'card-2']);
    expect(r.log.filter(line => line.startsWith('error'))).toEqual([]);
  });

  test('request answers a promise that resolves once the request is handled and its step is saved', async () => {
    const r = rig();
    await r.desk.request(1, 'session/request_permission', params('t1'));
    expect(r.desk.head?.requestId).toBe('card-1');
    expect(r.steps.map(step => step.event?.t)).toEqual(['asked']);
    await r.desk.request(2, 'session/request_permission', { nonsense: true });
    expect(r.log.at(-1)).toBe('step closed card-1');
    await r.desk.request(3, 'fs/read', {});
    expect(r.log.at(-1)).toBe('error 3 -32601');
  });

  test('a method that is not a permission request is refused and records nothing', async () => {
    const r = rig();
    r.desk.request(5, 'fs/read_text_file', {});
    await settle(r.desk);
    expect(r.log).toEqual(['error 5 -32601']);
  });

  test('a bad request, another session, or the handshake still open is refused, and the message is closed in that step', async () => {
    for (const change of [
      (r: Rig) => {
        r.state.starting = true;
      },
      (r: Rig) => {
        r.state.sessionId = 'other';
      },
    ]) {
      const r = rig();
      change(r);
      await ask(r, 1);
      expect(r.log).toEqual(['error 1 -32602', 'step closed ']);
    }
    const r = rig();
    r.desk.request(1, 'session/request_permission', { nonsense: true });
    await settle(r.desk);
    expect(r.log).toEqual(['error 1 -32602', 'step closed ']);
  });

  test('the same request twice is one card: the second only closes the message', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 1);
    expect(r.desk.all()).toHaveLength(1);
    expect(r.log.at(-1)).toBe('step closed card-1');
  });

  test('the seventeenth is refused as invalid params, as a second one was before the line', async () => {
    const r = rig();
    for (let rpc = 1; rpc <= 16; rpc += 1) await ask(r, rpc);
    await ask(r, 17);
    expect(r.desk.all()).toHaveLength(16);
    expect(r.log.filter(line => line === 'error 17 -32602')).toHaveLength(1);
  });

  test('a question that does not fit what a run keeps is refused, never held: an id of 300 letters, a request of 16 rows', async () => {
    const r = rig();
    r.desk.request('x'.repeat(300), 'session/request_permission', params('long-id'));
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
    expect(r.log.some(line => line.startsWith('error') && line.endsWith('-32602'))).toBe(true);
    expect(r.log).toContain('warn an ACP permission request was refused: it does not fit what a run keeps');
    // The agent's own limits already refuse a label of 500 letters and an option id of 500: nothing is held, nothing stands still.
    const long = rig();
    await ask(long, 1, 't1', {
      options: [{ optionId: 'y'.repeat(500), name: 'n'.repeat(500), kind: 'allow_once' }],
    } as Partial<PermissionParams>);
    expect(long.desk.head).toBeUndefined();
    expect(long.log.some(line => line.startsWith('error 1'))).toBe(true);
  });

  test('a request that comes after the agent has gone is dropped; a masker that fails is said, never thrown', async () => {
    const r = rig();
    r.desk.request(1, 'session/request_permission', params('t1'));
    r.state.exited = true;
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
    const broken = rig();
    broken.fail.hold = true;
    await ask(broken, 1);
    expect(broken.log).toContain('warn an ACP permission request could not be handled');
  });

  test('the launch mode that allows once answers at once, before the step that records it, and holds no card', async () => {
    const r = rig();
    r.state.permissions = 'allow-once';
    await ask(r, 1);
    expect(r.log).toEqual(['respond 1 {"outcome":{"outcome":"selected","optionId":"yes"}}', 'step chose ']);
    expect(r.steps[0]?.event).toMatchObject({ t: 'chose', auto: true, label: 'Allow' });
    expect(r.desk.head).toBeUndefined();
  });

  test('allow-once with no one-time allow offered asks the person', async () => {
    const r = rig();
    r.state.permissions = 'allow-once';
    await ask(r, 1, 't1', {
      options: [
        { optionId: 'a', name: 'Always', kind: 'allow_always' },
        { optionId: 'no', name: 'Deny', kind: 'reject_once' },
      ],
    } as Partial<PermissionParams>);
    expect(r.desk.head?.requestId).toBe('card-1');
  });
});

describe('under Auto', () => {
  const YES = 'respond 1 {"outcome":{"outcome":"selected","optionId":"yes"}}';
  const onAuto = (says: Rig['auto']['says']): Rig => {
    const r = rig();
    r.state.permissions = 'auto';
    r.auto.says = says;
    return r;
  };

  test('what goes is answered at once, in the same breath as the question, and written down', async () => {
    const r = onAuto(() => ({ goes: true }));
    const asked = r.desk.request(1, 'session/request_permission', params('t1'));
    expect(r.log[0]).toBe(YES);
    await asked;
    expect(r.steps[0]?.event).toMatchObject({ t: 'chose', auto: true, label: 'Allow' });
    expect(r.desk.head).toBeUndefined();
  });

  test('what asks is a card that says why; a look that fails asks too', async () => {
    const why = 'It ends a program.';
    for (const [says, words] of [
      [() => ({ asks: why }), why],
      [async () => ({ asks: why }), why],
      [
        () => {
          throw new Error('x');
        },
        AUTO_CANNOT_SAY,
      ],
      [() => Promise.reject(new Error('x')), AUTO_CANNOT_SAY],
    ] as const) {
      const r = onAuto(says);
      await ask(r, 1);
      expect(r.desk.head?.view).toHaveProperty('detail', `\n\n${words}`);
      expect(r.log).toEqual(['step asked card-1']);
    }
  });

  test('what is sent back is a no at once with its sentence: no card, and no record that somebody chose', async () => {
    const why = 'Run this as two commands.';
    const no = `respond 1 {"outcome":{"outcome":"selected","optionId":"no"},"_meta":{"ferretry.dev":{"refused":"${why}"}}}`;
    for (const says of [() => ({ refuses: why }), async () => ({ refuses: why })]) {
      const r = onAuto(says);
      await ask(r, 1);
      expect(r.log).toEqual([no, 'step closed ']);
      expect(r.desk.head).toBeUndefined();
    }
    const stopped = onAuto(async () => ({ refuses: why }));
    const first = stopped.desk.request(1, 'session/request_permission', params('t1'));
    stopped.desk.cancelAll();
    await first;
    expect(stopped.log).toEqual([`respond 1 ${cancelled}`, 'step closed ']);
    // An agent that offers no such answer: a person reads the sentence.
    const only = onAuto(() => ({ refuses: why }));
    await ask(only, 1, 't1', {
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
    } as Partial<PermissionParams>);
    expect(only.desk.head?.view).toHaveProperty('detail', `\n\n${why}`);
  });

  test('a yes that took its time is not said after a Stop, nor to an agent that is gone', async () => {
    const slow = onAuto(async () => ({ goes: true }));
    await ask(slow, 1);
    expect(slow.log).toEqual([YES, 'step chose ']);
    const stopped = onAuto(async () => ({ goes: true }));
    const first = stopped.desk.request(1, 'session/request_permission', params('t1'));
    stopped.desk.cancelAll();
    await first;
    expect(stopped.log).toEqual([`respond 1 ${cancelled}`, 'step closed ']);
    const gone = onAuto(async () => ({ goes: true }));
    const second = gone.desk.request(1, 'session/request_permission', params('t1'));
    gone.state.exited = true;
    await second;
    expect(gone.log).toEqual([]);
  });

  test('an app call is never answered by it, and with no one-time allow offered a person is asked', async () => {
    const r = onAuto(() => ({ goes: true }));
    r.state.extensionsInFlight = 1;
    await ask(r, 1, 'app_call_1');
    expect(r.auto.asked).toEqual([]);
    expect(r.desk.head?.requestId).toBe('card-1');
    const always = onAuto(() => ({ goes: true }));
    await ask(always, 1, 't1', {
      options: [
        { optionId: 'a', name: 'Always', kind: 'allow_always' },
        { optionId: 'no', name: 'Deny', kind: 'reject_once' },
      ],
    } as Partial<PermissionParams>);
    expect(always.desk.head?.requestId).toBe('card-1');
  });

  test('what it would let go meets the work rule first; past that rule it is Auto that decides, by the setting of then', async () => {
    const no = onAuto(() => ({ goes: true }));
    no.rule.says = async () => 'triage first';
    await ask(no, 1);
    expect(no.log[0]).toContain('triage first');
    expect(no.auto.asked).toEqual([]);
    const past = onAuto(() => ({ asks: 'It ends a program.' }));
    past.rule.says = async () => undefined;
    await ask(past, 1);
    expect(past.auto.asked).toEqual(['t1']);
    expect(past.desk.head?.view).toHaveProperty('detail', '\n\nIt ends a program.');
    const changed = onAuto(() => ({ goes: true }));
    changed.rule.says = async () => {
      changed.state.permissions = 'ask';
      return undefined;
    };
    await ask(changed, 1);
    expect(changed.auto.asked).toEqual([]);
    expect(changed.desk.head?.requestId).toBe('card-1');
  });

  test('the other two ways never ask it', async () => {
    for (const permissions of ['ask', 'allow-once'] as const) {
      const r = rig();
      r.state.permissions = permissions;
      await ask(r, 1);
      expect(r.auto.asked).toEqual([]);
    }
  });
});

describe('an app call asks', () => {
  const appAsk = (r: Rig, rpc: number): Promise<void> => ask(r, rpc, `app_call_${rpc}`);

  test('with no app request waiting, nobody is asked: the agent is told cancelled, then the message is closed', async () => {
    const r = rig();
    await appAsk(r, 1);
    expect(r.log).toEqual([`respond 1 ${cancelled}`, 'step closed ']);
  });

  test('with one waiting it is a card marked for the extension, and it leaves with that request, cancelled', async () => {
    const r = rig();
    r.state.extensionsInFlight = 1;
    await appAsk(r, 1);
    await ask(r, 2);
    expect(r.desk.all().map(open => open.forExtension)).toEqual([true, false]);
    r.desk.extensionEnded();
    expect(r.desk.all().map(open => open.request.requestId)).toEqual(['card-1', 'card-2']);
    expect(r.log.filter(line => line === `respond 1 ${cancelled}`)).toHaveLength(0);
    r.state.extensionsInFlight = 0;
    r.desk.extensionEnded();
    await settle(r.desk);
    expect(r.desk.all().map(open => open.request.requestId)).toEqual(['card-2']);
    expect(r.log).toContain(`respond 1 ${cancelled}`);
    expect(r.log.at(-1)).toBe('step line card-2');
  });

  test('after a join a question an app call caused is answered cancelled and leaves; the others stay', async () => {
    const saved = (rpcId: number, requestId: string, forExtension: boolean): SavedAsk => ({
      request: holdRequest(rpcId, requestId, params(`t${rpcId}`), 'fake-acp', text => text, `key-t${rpcId}`),
      forExtension,
      answering: false,
    });
    const r = rig([saved(1, 'card-1', true), saved(2, 'card-2', false)]);
    expect(r.desk.reopen()).toBe(false);
    await settle(r.desk);
    expect(r.desk.all().map(open => open.request.requestId)).toEqual(['card-2']);
    expect(r.log).toContain(`respond 1 ${cancelled}`);
  });

  test('a word that closes a card hands its step to the port inside the same call when nothing is in flight', async () => {
    const r = rig();
    await ask(r, 1);
    await settle(r.desk);
    const before = r.calls.step;
    r.desk.wentOn('key-t1', 'failed');
    // Synchronously: the port is called before wentOn returns, not a microtask later.
    expect(r.calls.step - before).toBe(1);
    await settle(r.desk);
  });

  test('a commit made for the line of the agent in hand says so; one made from outside (a tap, Stop, the end of a prompt) does not', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    // The request's own commits: the place behind its line goes with them.
    expect(r.steps.map(step => step.own)).toEqual([true, true]);
    r.steps.length = 0;
    // A person's tap on card 1 while question 3 is still being made: not for the line in hand.
    const making = hold(r, 'hold');
    r.desk.request(3, 'session/request_permission', params('t3'));
    await tick();
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
    expect(r.steps.map(step => [step.event?.t ?? 'line', step.own])).toEqual([
      ['line', false],
      ['chose', false],
    ]);
    making.release();
    await settle(r.desk);
    expect(r.steps.at(-1)).toMatchObject({ event: { t: 'asked' }, own: true });
    r.steps.length = 0;
    r.desk.cancelAll();
    r.desk.closeAll();
    await settle(r.desk);
    expect(r.steps.map(step => step.own)).toEqual([false]);
    // A tool's word that closes a card is for its line.
    await ask(r, 4);
    r.steps.length = 0;
    r.desk.wentOn('key-t4', 'failed');
    await settle(r.desk);
    expect(r.steps.map(step => step.own)).toEqual([true]);
    // The end of an app call is from outside.
    r.state.extensionsInFlight = 1;
    await appAsk(r, 5);
    r.steps.length = 0;
    r.state.extensionsInFlight = 0;
    r.desk.extensionEnded();
    await settle(r.desk);
    expect(r.steps.map(step => step.own)).toEqual([false]);
  });

  test('a step port that throws at once (not a rejection) is a failed commit, never an exception out of the desk', async () => {
    const r = rig();
    await ask(r, 1);
    (r.ports as { step: unknown }).step = () => {
      throw new Error('at once');
    };
    expect(() => r.desk.cancelAll()).not.toThrow();
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
  });

  test('extensionEnded with no app question open does nothing', async () => {
    const r = rig();
    await ask(r, 1);
    const before = r.log.length;
    r.desk.extensionEnded();
    expect(r.log).toHaveLength(before);
  });
});

describe('a person answers', () => {
  test('the answer is saved as "on its way" first, then sent, then the card leaves; nothing says which answer', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    r.log.length = 0;
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
    expect(r.log).toEqual([
      'step line card-1*,card-2',
      'respond 1 {"outcome":{"outcome":"selected","optionId":"yes"}}',
      'step chose card-2',
    ]);
    expect(r.desk.head?.requestId).toBe('card-2');
    // The saved line differs from the one before it in ONE thing: the head is answering. Not which answer.
    const saved = r.steps[2]?.asks[0];
    expect(saved?.answering).toBe(true);
    expect(JSON.stringify({ ...saved, answering: false })).toBe(JSON.stringify(r.steps[1]?.asks[0]));
  });

  test('a yes can never fall on the next card: a card that is not the head is gone, and so is one already answered', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    expect(await r.desk.answer('card-2', { kind: 'choice', number: 1 })).toBe('gone');
    expect(await r.desk.answer('card-1', { kind: 'deny' })).toBe('answered');
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('gone');
    expect(r.log.filter(line => line.startsWith('respond 2'))).toEqual([]);
    expect(await rig().desk.answer('card-1', { kind: 'deny' })).toBe('gone');
  });

  test('two answers at the same moment send one', async () => {
    const r = rig();
    await ask(r, 1);
    const [first, second] = await Promise.all([
      r.desk.answer('card-1', { kind: 'choice', number: 1 }),
      r.desk.answer('card-1', { kind: 'choice', number: 2 }),
    ]);
    expect([first, second].sort()).toEqual(['answered', 'gone']);
    expect(r.log.filter(line => line.startsWith('respond'))).toHaveLength(1);
  });

  test('a number that is no row is invalid and changes nothing', async () => {
    const r = rig();
    await ask(r, 1);
    const before = r.log.length;
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 9 })).toBe('invalid_choice');
    expect(r.log).toHaveLength(before);
  });

  test('when "on its way" cannot be saved nothing is sent and the card can be answered again', async () => {
    const r = rig();
    await ask(r, 1);
    r.fail.step = true;
    await expect(r.desk.answer('card-1', { kind: 'choice', number: 1 })).rejects.toThrow('disk');
    expect(r.log.some(line => line.startsWith('respond'))).toBe(false);
    expect(r.desk.all()[0]?.answering).toBe(false);
    r.fail.step = false;
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
  });
});

describe('Stop, the end of the prompt, the end of the agent', () => {
  test('Stop answers every open question cancelled, in order, at once, and the line is empty', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    r.log.length = 0;
    r.desk.cancelAll();
    expect(r.log).toEqual([`respond 1 ${cancelled}`, `respond 2 ${cancelled}`]);
    expect(r.desk.head).toBeUndefined();
    await settle(r.desk);
    expect(r.log.at(-1)).toBe('step closed ');
    r.desk.cancelAll();
    expect(r.log).toHaveLength(3);
  });

  test('the end of the prompt or of the agent clears the line and answers nobody', async () => {
    const r = rig();
    await ask(r, 1);
    r.log.length = 0;
    r.desk.closeAll();
    await settle(r.desk);
    expect(r.log).toEqual(['step line ']);
    r.desk.closeAll();
    await settle(r.desk);
    expect(r.log).toHaveLength(1);
  });

  test('a step that cannot be saved while closing is not an error for the agent', async () => {
    const r = rig();
    await ask(r, 1);
    r.fail.step = true;
    r.desk.closeAll();
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
  });
});

describe('the agent goes on', () => {
  test('completed with a question nobody answered: one line in the security log, one in the chat, the agent is told cancelled, the card closes', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    r.desk.wentOn('key-t1', 'completed');
    await settle(r.desk);
    expect(r.audits).toEqual(['card-1']);
    expect(r.steps.at(-1)?.event).toEqual({ t: 'error', at: '2026-12-26T00:00:00.000Z', message: WENT_ON_WITHOUT_YES });
    expect(r.desk.head?.requestId).toBe('card-2');
    expect(r.log).toContain('warn an ACP agent went on without a yes from Ferretry');
    expect(r.log).toContain(`respond 1 ${cancelled}`);
    expect(r.log.some(line => line.includes('selected'))).toBe(false);
  });

  test('in_progress closes nothing, before the question or again during it: the card stays, no alarm, nothing sent', async () => {
    const r = rig();
    r.desk.wentOn('key-t1', 'in_progress');
    await ask(r, 1);
    const before = r.log.length;
    r.desk.wentOn('key-t1', 'in_progress');
    r.desk.wentOn('key-t1', 'in_progress');
    expect(r.log).toHaveLength(before);
    expect(r.audits).toEqual([]);
    expect(r.desk.head?.requestId).toBe('card-1');
    // It ran before it asked, so a later "failed" is the agent giving up by itself: closed, cancelled, nothing said about a yes.
    r.desk.wentOn('key-t1', 'failed');
    await settle(r.desk);
    expect(r.audits).toEqual([]);
    expect(r.desk.head).toBeUndefined();
    expect(r.steps.every(step => step.event?.t !== 'error')).toBe(true);
    expect(r.log).toContain(`respond 1 ${cancelled}`);
  });

  test('in_progress that first comes while the question is open is noted: then failed is an alarm, and so is completed', async () => {
    const r = rig();
    await ask(r, 1);
    await ask(r, 2);
    r.desk.wentOn('key-t1', 'in_progress');
    expect(r.desk.head?.requestId).toBe('card-1');
    r.desk.wentOn('key-t1', 'failed');
    await settle(r.desk);
    expect(r.audits).toEqual(['card-1']);
    expect(r.steps.at(-1)?.event).toMatchObject({ t: 'error', message: WENT_ON_WITHOUT_YES });
    r.desk.wentOn('key-t2', 'completed');
    await settle(r.desk);
    expect(r.audits).toEqual(['card-1', 'card-2']);
  });

  test('failed with no in_progress before it closes the card without an alarm', async () => {
    const r = rig();
    await ask(r, 1);
    r.desk.wentOn('key-t1', 'failed');
    await settle(r.desk);
    expect(r.audits).toEqual([]);
    expect(r.desk.head).toBeUndefined();
    expect(r.log).toContain(`respond 1 ${cancelled}`);
  });

  test('a tool still pending, another tool, or no state at all says nothing', async () => {
    const r = rig();
    await ask(r, 1);
    const before = r.log.length;
    r.desk.wentOn('key-t1', 'pending');
    r.desk.wentOn('key-t1', undefined);
    r.desk.wentOn('key-other', 'completed');
    expect(r.log).toHaveLength(before);
    expect(r.audits).toEqual([]);
    expect(r.desk.head?.requestId).toBe('card-1');
  });

  test('a card whose answer was on its way before a restart closes quietly when its tool goes on, even seconds after the join', async () => {
    const answering: SavedAsk = {
      request: holdRequest(1, 'card-1', params('t1'), 'fake-acp', text => text, 'key-t1'),
      forExtension: false,
      answering: true,
    };
    const r = rig([answering]);
    expect(r.desk.reopen()).toBe(true);
    r.desk.wentOn('key-t1', 'in_progress');
    expect(r.desk.head?.requestId).toBe('card-1');
    await Bun.sleep(20);
    r.desk.wentOn('key-t1', 'completed');
    await settle(r.desk);
    expect(r.audits).toEqual([]);
    expect(r.desk.head).toBeUndefined();
    expect(r.log).toEqual(['step line ']);
  });

  test('the tools it has seen running are forgotten with the prompt', async () => {
    const r = rig();
    r.desk.wentOn('key-t1', 'in_progress');
    r.desk.closeAll();
    await ask(r, 1);
    r.desk.wentOn('key-t1', 'in_progress');
    r.desk.wentOn('key-t1', 'failed');
    await settle(r.desk);
    expect(r.audits).toEqual(['card-1']);
  });

  test('a tool the desk has seen too many of is not remembered, and nothing breaks', async () => {
    const r = rig();
    for (let tool = 0; tool < 300; tool += 1) r.desk.wentOn(`seen-${tool}`, 'in_progress');
    await ask(r, 1);
    expect(r.desk.head?.requestId).toBe('card-1');
  });
});

describe('an act that comes in while a step is being saved', () => {
  const answerWhileHeld = async (r: Rig): Promise<{ pending: Promise<string>; step: ReturnType<typeof hold> }> => {
    const step = hold(r, 'step');
    const pending = r.desk.answer('card-1', { kind: 'choice', number: 1 });
    await tick();
    return { pending, step };
  };
  const nothingYes = (r: Rig): void => {
    expect(r.log.some(line => line.includes('selected'))).toBe(false);
    expect(r.steps.some(step => step.event?.t === 'chose')).toBe(false);
  };

  test('Stop: the card is answered cancelled and the yes never goes out; nothing is recorded as chosen', async () => {
    const r = rig();
    await ask(r, 1);
    const { pending, step } = await answerWhileHeld(r);
    r.desk.cancelAll();
    step.release();
    expect(await pending).toBe('gone');
    await settle(r.desk);
    expect(r.log.filter(line => line.startsWith('respond'))).toEqual([`respond 1 ${cancelled}`]);
    nothingYes(r);
  });

  test('the end of the prompt or of the agent: the yes never goes out', async () => {
    const r = rig();
    await ask(r, 1);
    const { pending, step } = await answerWhileHeld(r);
    r.desk.closeAll();
    step.release();
    expect(await pending).toBe('gone');
    expect(r.log.some(line => line.startsWith('respond'))).toBe(false);
    nothingYes(r);
  });

  test('the end of the app request that caused the card: the card is answered cancelled and the yes never goes out', async () => {
    const r = rig();
    r.state.extensionsInFlight = 1;
    await ask(r, 1, 'app_call_1');
    const { pending, step } = await answerWhileHeld(r);
    r.state.extensionsInFlight = 0;
    r.desk.extensionEnded();
    step.release();
    expect(await pending).toBe('gone');
    await settle(r.desk);
    expect(r.log.filter(line => line.startsWith('respond'))).toEqual([`respond 1 ${cancelled}`]);
    nothingYes(r);
  });

  test('the tool completing meanwhile is a yes nobody gave: alarm, cancelled, and our yes is never sent behind it', async () => {
    const r = rig();
    await ask(r, 1);
    const { pending, step } = await answerWhileHeld(r);
    r.desk.wentOn('key-t1', 'completed');
    step.release();
    expect(await pending).toBe('gone');
    await settle(r.desk);
    expect(r.audits).toEqual(['card-1']);
    expect(r.log.filter(line => line.startsWith('respond'))).toEqual([`respond 1 ${cancelled}`]);
    nothingYes(r);
  });

  test('the allow-once launch: the allow is written FIRST and at once, then the one commit; a Stop during the save changes nothing sent', async () => {
    const r = rig();
    r.state.permissions = 'allow-once';
    const step = hold(r, 'step');
    r.desk.request(1, 'session/request_permission', params('t1'));
    await tick();
    expect(r.log.filter(line => line.startsWith('respond'))).toEqual([
      'respond 1 {"outcome":{"outcome":"selected","optionId":"yes"}}',
    ]);
    expect(r.log.filter(line => line.startsWith('step'))).toEqual([]);
    r.desk.cancelAll();
    step.release();
    await settle(r.desk);
    expect(r.log.filter(line => line.startsWith('respond'))).toEqual([
      'respond 1 {"outcome":{"outcome":"selected","optionId":"yes"}}',
    ]);
  });

  test('the allow-once launch with nothing written (a restart is letting go): no commit, so the line is read again and allowed then', async () => {
    const r = rig();
    r.state.permissions = 'allow-once';
    r.written.on = false;
    await expect(r.desk.request(1, 'session/request_permission', params('t1'))).rejects.toBeInstanceOf(
      AnswerNotWritten,
    );
    await settle(r.desk);
    expect(r.log.filter(line => line.startsWith('step'))).toEqual([]);
    expect(r.log.filter(line => line.startsWith('unwritten'))).toHaveLength(1);
  });

  test('a person\'s answer that was not written: the card is not settled, it stays marked, and a join says "not sure your answer arrived"', async () => {
    const r = rig();
    await ask(r, 1);
    r.written.on = false;
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('gone');
    await settle(r.desk);
    expect(r.desk.head?.requestId).toBe('card-1');
    expect(r.steps.filter(step => step.event?.t === 'chose')).toEqual([]);
    // What is SAVED still says "answering" (a join says "not sure"); in memory the card can be tapped again.
    expect(r.steps.at(-1)?.asks.map(open => open.answering)).toEqual([true]);
    r.written.on = true;
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
  });

  test('a request of another method is answered "method not found", and rejects when that was not written', async () => {
    const r = rig();
    await r.desk.request(1, 'fs/read_text_file', {});
    expect(r.log).toEqual(['error 1 -32601']);
    r.written.on = false;
    await expect(r.desk.request(2, 'fs/read_text_file', {})).rejects.toBeInstanceOf(AnswerNotWritten);
  });

  test('a question refused or cancelled while nothing can be written leaves no "closed" commit behind it', async () => {
    const r = rig();
    const making = hold(r, 'hold');
    const first = r.desk.request(1, 'session/request_permission', params('t1'));
    await tick();
    r.desk.cancelAll();
    r.written.on = false;
    making.release();
    // The request REJECTS (so whoever reads the agent's lines does not move its place behind it): nothing is committed.
    await expect(first).rejects.toBeInstanceOf(AnswerNotWritten);
    await settle(r.desk);
    expect(r.log.filter(line => line.startsWith('step'))).toEqual([]);
    expect(r.log.filter(line => line.startsWith('unwritten'))).toHaveLength(1);
    r.log.length = 0;
    await expect(r.desk.request(2, 'session/request_permission', { nonsense: true })).rejects.toBeInstanceOf(
      AnswerNotWritten,
    );
    await settle(r.desk);
    expect(r.log.filter(line => line.startsWith('step'))).toEqual([]);
    expect(r.log).toContain('unwritten error 2 -32602');
  });

  test('a question still being made when Stop comes is never shown: it is answered cancelled', async () => {
    const r = rig();
    const making = hold(r, 'hold');
    r.desk.request(1, 'session/request_permission', params('t1'));
    await tick();
    r.desk.cancelAll();
    making.release();
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
    expect(r.log).toContain(`respond 1 ${cancelled}`);
  });

  test('a save that fails while another question has joined: the head is answerable again, and answers go out once', async () => {
    const r = rig();
    await ask(r, 1);
    const step = hold(r, 'step');
    const pending = r.desk.answer('card-1', { kind: 'choice', number: 1 });
    const failure = pending.then(
      () => 'answered',
      () => 'failed',
    );
    await tick();
    r.desk.request(2, 'session/request_permission', params('t2'));
    await tick();
    expect(r.desk.all().map(open => open.request.requestId)).toEqual(['card-1', 'card-2']);
    step.fail();
    expect(await failure).toBe('failed');
    expect(r.desk.all().map(open => open.answering)).toEqual([false, false]);
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
    expect(r.log.filter(line => line === `respond 1 ${selected}`)).toHaveLength(1);
  });
});

describe('a tool that finishes while its question is still being made', () => {
  test('completed first: the agent went on before it could be asked: alarm, cancelled, and no card is ever shown', async () => {
    const r = rig();
    const making = hold(r, 'hold');
    r.desk.request(1, 'session/request_permission', params('t1'));
    await tick();
    r.desk.wentOn('key-t1', 'completed');
    making.release();
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
    expect(r.audits).toEqual(['card-1']);
    expect(r.log).toContain(`respond 1 ${cancelled}`);
    expect(r.steps.at(-1)?.event).toMatchObject({ t: 'error', message: WENT_ON_WITHOUT_YES });
  });

  test('failed first: closed and cancelled, nothing said about a yes; a word that came BEFORE the request does not count', async () => {
    const r = rig();
    r.desk.wentOn('key-t1', 'completed');
    const making = hold(r, 'hold');
    r.desk.request(1, 'session/request_permission', params('t1'));
    await tick();
    r.desk.wentOn('key-t2', 'failed');
    making.release();
    await settle(r.desk);
    // The old "completed" of t1 was before this request: the card is shown.
    expect(r.desk.head?.requestId).toBe('card-1');
    r.desk.cancelAll();
    const again = hold(r, 'hold');
    r.desk.request(2, 'session/request_permission', params('t2'));
    await tick();
    r.desk.wentOn('key-t2', 'failed');
    again.release();
    await settle(r.desk);
    expect(r.desk.head).toBeUndefined();
    expect(r.audits).toEqual([]);
    expect(r.log).toContain(`respond 2 ${cancelled}`);
  });
});

describe('what a restart leaves behind in the desk', () => {
  const answeringOne = (): SavedAsk => ({
    request: holdRequest(1, 'card-1', params('t1'), 'fake-acp', text => text, 'key-t1'),
    forExtension: false,
    answering: true,
  });

  test('a reopened card that is answered again forgets it was unsure: the same tool asking once more and completing is an alarm', async () => {
    const r = rig([answeringOne()]);
    expect(r.desk.reopen()).toBe(true);
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
    await ask(r, 3, 't1');
    r.desk.wentOn('key-t1', 'completed');
    await settle(r.desk);
    expect(r.audits).toEqual(['card-3']);
    expect(r.log).toContain(`respond 3 ${cancelled}`);
  });

  test('Stop and the end of a prompt forget it too', async () => {
    for (const end of [(r: Rig) => r.desk.cancelAll(), (r: Rig) => r.desk.closeAll()]) {
      const r = rig([answeringOne()]);
      r.desk.reopen();
      end(r);
      await ask(r, 3, 't1');
      r.desk.wentOn('key-t1', 'completed');
      await settle(r.desk);
      expect(r.audits).toEqual(['card-3']);
    }
  });

  test('after a join the tools of the open cards count as running: a repeated in_progress is no news, and a later failed no alarm', async () => {
    const r = rig([{ ...answeringOne(), answering: false }]);
    r.desk.reopen();
    r.desk.wentOn('key-t1', 'in_progress');
    r.desk.wentOn('key-t1', 'failed');
    await settle(r.desk);
    expect(r.audits).toEqual([]);
    expect(r.desk.head).toBeUndefined();
  });

  test('a failed save of a card that Stop took away does not un-mark the card being answered now', async () => {
    const r = rig();
    await ask(r, 1);
    const step = hold(r, 'step');
    const first = r.desk.answer('card-1', { kind: 'choice', number: 1 }).then(
      () => 'answered',
      () => 'failed',
    );
    await tick();
    r.desk.cancelAll();
    r.desk.request(2, 'session/request_permission', params('t2'));
    await tick();
    const second = r.desk.answer('card-2', { kind: 'choice', number: 1 });
    await tick();
    step.fail();
    expect(await first).toBe('failed');
    expect(await second).toBe('answered');
    expect(r.log.filter(line => line === `respond 2 ${selected}`)).toHaveLength(1);
  });
});

describe('a join', () => {
  test('the head whose answer was on its way is said to be unsure, and can be answered again', async () => {
    const answering: SavedAsk = {
      request: holdRequest(1, 'card-1', params('t1'), 'fake-acp', text => text, 'key-t1'),
      forExtension: false,
      answering: true,
    };
    const r = rig([answering]);
    expect(r.desk.head?.requestId).toBe('card-1');
    expect(r.desk.reopen()).toBe(true);
    const question = (r.desk.head?.view as { question?: string } | undefined)?.question ?? '';
    expect(question.startsWith(NOT_SURE_ARRIVED)).toBe(true);
    expect(question.length).toBeLessThanOrEqual(300);
    expect(r.desk.reopen()).toBe(false);
    expect(await r.desk.answer('card-1', { kind: 'choice', number: 1 })).toBe('answered');
  });

  test('settled resolves when every step handed over is saved', async () => {
    const r = rig();
    await ask(r, 1);
    await r.desk.settled();
    expect(r.steps).toHaveLength(1);
  });
});
