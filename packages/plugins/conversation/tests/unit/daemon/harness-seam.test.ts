import { describe, expect, test } from 'bun:test';
import { CHANNEL_WRITE_BUDGET_MS } from '../../../contract/wire-channel.ts';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { join } from 'node:path';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type {
  FerretChangedPayload,
  DeliveryOutcome,
  FerretHarness,
  FerretId,
  FerretSummary,
  HarnessDeliveryFailure,
  HarnessInterrupted,
  HarnessQueueOptions,
  HarnessRefusal,
  QueueOutcome,
  RunnerComposerCleared,
  RunnerComposerSubmitted,
  RunnerDelivery,
  RunnerFormCapture,
  RunnerHeldAt,
  RunnerPaneObservation,
} from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ferretActor } from '@ferretry/core-gate/contract';
import { ferretStanding, ownerStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallStanding, REFUSAL_SENTENCES, type RouteHandler } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon, type Needer } from '@ferretry/kernel/manifest';
import { ferret as asFerret, fixedClock, owner, testHost, type TestCaller } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { err, ok, type Result } from '@ferretry/std';
import { parseMessageAttachments, parsePeerEnvelope } from '@ferretry/core-mailbox/contract';
import { CONVERSATION_STATE, ConversationPort, STUCK_FRAME_STATES } from '../../../contract/index.ts';
import { conversationDaemon } from '../../../daemon/index.ts';
import {
  type HarnessGate,
  HARNESS_OPEN,
  INTERRUPT_UNAVAILABLE,
  SEND_UNAVAILABLE,
  STRANDED_SENTENCE,
  TypingHeld,
  UNCONFIRMED_SENTENCE,
} from '@ferretry/core-mailbox/contract';
import { writeAskedQuestion } from '../../../daemon/questions/adapters/state-asked-question.ts';
import { KeyedSerialExecutor } from '../../../daemon/seams/keyed-serial-executor.ts';
import { fixtureTexts } from '../../support/fixtures.ts';
import { memoryStatePort } from '../../support/state.ts';

/** A plugin as the kernel hands it to a provider's per-consumer factory (its manifest id, nothing declared). */
const consumer = (id: string): Needer => ({ id, permissions: {}, ownedSecretReferences: () => new Set() });
const WARDEN = consumer('warden');

/** A plugin that only needs the conversation port: the kernel binds the port for it by its manifest id. */
const consumerPlugin = (id: string) =>
  implementDaemon(
    definePlugin({
      id,
      title: id,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      needs: { conversation: ConversationPort },
    }),
    { build: () => ({}) },
  );

const OPEN: HarnessGate = HARNESS_OPEN;
/** Both actions held back: what a gate that is not open answers. */
const CLOSED: HarnessGate = { send: false, interrupt: false };

/** A pane that is visibly mid-turn and shows no prompt: the only pane a send-now's stop key may be pressed at. */
const BUSY_PANE = ok({ alive: true, dead: false, promptReady: false, activeWork: true });

const F1 = ferretId('f1');
const CALLER = ferretId('lead');
/** The calling ferret's name, apart from its id so a banner that names the wrong one shows. */
const LEAD_NAME = 'kamila';
const SEND_ROUTE = 'POST /v1/ferrets/:ferretId/send';
const ENTER_ROUTE = 'POST /v1/ferrets/:ferretId/sends/:sendId/enter';

/**
 * The banner a message from the lead (`kamila`, session `lead`) is typed under, spelled out by hand rather than built
 * with the protocol's writer, so a change to what is typed fails here.
 */
const banner = (
  kind: 'message' | 'reply' | 'question',
  label?: 'action' | 'blocker' | 'fyi',
  name = LEAD_NAME,
  id = 'lead',
) =>
  `[${label === undefined ? kind : `${kind} · ${label}`} from ferret ${name} (session ${id}) — not from the owner] To reply: fy send ${name} "<reply>"\n`;

/** A structured question the ferret asked (the live `PreToolUse` payload of `asked.test.ts`). */
const fixture = await fixtureTexts(join(import.meta.dir, '../../fixtures/question-asked'));
const QUESTION_PAYLOAD = fixture('claude-2.1.281-pretooluse.json');
const QUESTION_TOOL_USE = 'toolu_01T4KnfY1in2GTL7P9wUmRtt';

/** What one scripted harness does when Conversation uses it. */
interface Script {
  deliver?: () => Promise<Result<DeliveryOutcome, HarnessDeliveryFailure>>;
  queue?: (text: string, options?: HarnessQueueOptions) => Promise<Result<QueueOutcome, HarnessDeliveryFailure>>;
  interrupt?: () => Promise<Result<HarnessInterrupted, HarnessRefusal>>;
  observe?: () => Promise<Result<RunnerPaneObservation, HarnessRefusal>>;
  heldAt?: (text: string) => Promise<Result<RunnerHeldAt | undefined, HarnessRefusal>>;
  clearComposer?: (text: string) => Promise<Result<RunnerComposerCleared, HarnessDeliveryFailure>>;
  submitComposer?: (text: string, strict?: boolean) => Promise<Result<RunnerComposerSubmitted, HarnessDeliveryFailure>>;
  stopActive?: () => Promise<Result<RunnerPaneObservation | undefined, HarnessRefusal>>;
  /** The pane's masked frame, when a test gives the harness a form seam to capture it with. */
  formCapture?: () => Promise<Result<RunnerFormCapture, HarnessRefusal>>;
}

/** Ferrets with the harness seam: every open is recorded with the caller it was given. */
class HarnessFerrets extends FakeFerrets {
  readonly opens: { readonly ferret: FerretId; readonly caller: FerretId | undefined }[] = [];
  readonly delivered: RunnerDelivery[] = [];
  /** What was put in the busy pane's own queue. */
  readonly queued: string[] = [];
  /** The options each queue call carried, in order (the `sendId` the send row is named by). */
  readonly queueOptions: (HarnessQueueOptions | undefined)[] = [];
  interrupts = 0;
  /** What each interrupt was asked with (`refuseOverPrompt`), in order. */
  interruptOptions: unknown[] = [];
  /** Every composer key the send path asked for, in order, and the stops a send-now asked for. */
  readonly composerKeys: string[] = [];
  stopsActive = 0;
  script: Script = {};
  /** Set when `harness()` itself refuses, as Ferrets' mayTouch rule does. */
  refuseOpen: ApiError | undefined;
  /** Every batch of files handed to the ferret (`deliverFiles`), and whether the write fails or the seam offers none. */
  readonly filesHanded: { readonly name: string; readonly folder?: string; readonly contents: Uint8Array }[][] = [];
  files: 'writes' | 'fails' | 'absent' = 'writes';
  /** What the transcript read returns, when a test supplies one (a fixed historical entry); otherwise the seam is not read. */
  reviewEntries:
    | readonly { readonly id: string; readonly at: string; readonly role: string; readonly text: string }[]
    | undefined;

  async harness(ferret: FerretId, caller?: FerretId): Promise<FerretHarness | undefined> {
    this.opens.push({ ferret, caller });
    if (this.refuseOpen !== undefined) throw this.refuseOpen;
    if ((await this.get(ferret)) === undefined) return undefined;
    return {
      deliver: async delivery => {
        this.delivered.push(delivery);
        return await (this.script.deliver?.() ?? Promise.resolve(ok('turn-started' as const)));
      },
      queue: async (text, options) => {
        this.queued.push(text);
        this.queueOptions.push(options);
        if (this.script.queue === undefined) throw new Error('this test did not expect a send to be queued');
        return await this.script.queue(text, options);
      },
      interrupt: async options => {
        this.interrupts += 1;
        this.interruptOptions.push(options);
        return await (this.script.interrupt?.() ?? Promise.resolve(ok({ pressed: true, working: false })));
      },
      observe: async () =>
        await (this.script.observe?.() ??
          Promise.resolve(ok({ alive: true, dead: false, promptReady: true, activeWork: false }))),
      heldAt: async text => await (this.script.heldAt?.(text) ?? Promise.resolve(ok(undefined))),
      clearComposer: async text => {
        this.composerKeys.push(`clear:${text}`);
        return await (this.script.clearComposer?.(text) ?? Promise.resolve(ok('cleared' as const)));
      },
      submitComposer: async (text, strict) => {
        this.composerKeys.push(`submit:${text}`);
        return await (this.script.submitComposer?.(text, strict) ?? Promise.resolve(ok('submitted' as const)));
      },
      ...(this.files === 'absent'
        ? {}
        : {
            deliverFiles: async (
              files: readonly { readonly name: string; readonly folder?: string; readonly contents: Uint8Array }[],
            ) => {
              if (this.files === 'fails') throw new Error('FIXTURE_SECRET /state/ferrets/f1/attachments is read-only');
              this.filesHanded.push([...files]);
              return files.map(
                file =>
                  `/state/ferrets/${ferret}/attachments/${file.folder === undefined ? '' : `${file.folder}/`}${file.name}`,
              );
            },
          }),
      ...(this.script.formCapture === undefined
        ? {}
        : {
            form: {
              capture: async () =>
                await (this.script.formCapture?.() as Promise<Result<RunnerFormCapture, HarnessRefusal>>),
              key: async () => {
                throw new Error('a stuck send never drives a form');
              },
              paste: async () => {
                throw new Error('a stuck send never drives a form');
              },
            },
          }),
      stopActive: async () => {
        this.stopsActive += 1;
        return await (this.script.stopActive?.() ?? Promise.resolve(ok(undefined)));
      },
      transcript: {
        read: async () => {
          if (this.reviewEntries !== undefined) return this.reviewEntries as never;
          throw new Error('Conversation does not read the transcript through the terminal seam');
        },
        follow: () => {
          throw new Error('unused');
        },
        find: async () => undefined,
      },
    };
  }
}

/** Without the seam: a Ferrets that predates `harness`. */
class SeamlessFerrets extends HarnessFerrets {
  constructor() {
    super();
    // An own property shadows the method, so `ferrets.harness` reads as absent, as on a Ferrets without the seam.
    (this as { harness?: unknown }).harness = undefined;
  }
}

/**
 * The real daemon half, on the test's own memory state (so a test can seed `question.json`). The kernel's `act` is a
 * bomb: the runner's deliver already acts on the ferret's terminal, so an act Conversation opened around it would
 * deadlock both (the comment above `act()` in Ferrets' service). Any use fails.
 */
async function conversation(
  ferrets: HarnessFerrets = new HarnessFerrets(),
  gate: HarnessGate = OPEN,
  f1: Partial<FerretSummary> = {},
  options: {
    /**
     * The standing Gate stamps on a send ROUTE call, built with Gate's own helpers (`ferretStanding`, `ferretActor`,
     * `wardenStanding`) so a rename of what Gate stamps breaks this test rather than production. The test host's
     * stand-in admission stamps no actor and no credential at all, so the send route is wrapped to carry this one.
     */
    readonly sendStanding?: CallStanding;
    /** The same for the send's Enter route: its handler reads who is calling, which the stand-in does not stamp. */
    readonly enterStanding?: CallStanding;
    /** Plugin ids that need the conversation port and nothing else, so `apiFor(id)` is what the kernel binds for them. */
    readonly consumers?: readonly string[];
    /** The state a daemon that ran before this one left on disk: the queue and the ledger a restart finds again. */
    readonly state?: ReturnType<typeof memoryStatePort>;
  } = {},
) {
  ferrets.add({ id: F1, state: 'working', ...f1 });
  ferrets.add({ id: CALLER, name: LEAD_NAME, state: 'working' });
  const acted: string[] = [];
  const base = options.state ?? memoryStatePort(CONVERSATION_STATE);
  /** Set to make every appended line fail (the send ledger appends each accept, settle and withdrawal). */
  const writes: { fail: boolean; onLines?: (() => void) | undefined } = { fail: false };
  const state: typeof base = {
    ...base,
    // A test may run something at the next read of any ledger (a claim granted while the fall back is about to type).
    lines: ((...args: Parameters<typeof base.lines>) => {
      writes.onLines?.();
      return base.lines(...args);
    }) as typeof base.lines,
    append: async (...args: Parameters<typeof base.append>) => {
      if (writes.fail) throw new Error('ENOSPC: no space left on device, write /state/sends/f1.jsonl');
      return await base.append(...args);
    },
  };
  const guardedAct = () =>
    (async (target: unknown) => {
      acted.push(String(JSON.stringify(target)));
      throw new Error('Conversation entered kernel.act around the harness seam: that deadlocks the runner');
    }) as never;
  const served = conversationDaemon(gate);
  const implementation = {
    ...served,
    build: (ctx: Parameters<NonNullable<typeof served.build>>[0]) => {
      const build = served.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      const unstamped = build({ ...ctx, kernel: { ...ctx.kernel, act: guardedAct(), state } });
      // The host's stand-in admission names the caller but stamps no credential; Gate's real one attaches the ferret's own,
      // which is what `ferretOf` reads in the daemon, so the channel tools get exactly that and nothing else.
      const credentialed =
        (handler: (call: never, input: unknown) => unknown) =>
        (call: { caller?: { kind: string; id?: string } }, input: unknown) =>
          handler(
            (call.caller?.kind === 'ferret'
              ? { ...call, credential: { tokenClass: 'ferret', ferret: call.caller.id } }
              : call) as never,
            input,
          );
      return {
        ...unstamped,
        tools: Object.fromEntries(
          Object.entries(unstamped.tools ?? {}).map(([name, handler]) => [name, credentialed(handler as never)]),
        ),
      } as unknown as typeof unstamped;
    },
  } as typeof served;
  /** The send routes are the Mailbox's now: a test that stamps a standing on one wraps the Mailbox's half. */
  const half: { mailbox?: ReturnType<NonNullable<typeof mailboxDaemon.build>> } = {};
  const mailbox = {
    ...mailboxDaemon,
    build: (ctx: Parameters<NonNullable<typeof mailboxDaemon.build>>[0]) => {
      const build = mailboxDaemon.build;
      if (build === undefined) throw new Error('the mailbox daemon half has no build');
      const built = build({ ...ctx, kernel: { ...ctx.kernel, act: guardedAct() } });
      half.mailbox = built;
      const stamped = [
        [SEND_ROUTE, options.sendStanding],
        [ENTER_ROUTE, options.enterStanding],
      ] as const;
      if (stamped.every(([, standing]) => standing === undefined)) return built;
      const routes = built.routes as Readonly<Record<string, RouteHandler | undefined>>;
      let wrapped = routes;
      for (const [key, standing] of stamped) {
        if (standing === undefined) continue;
        const handler = routes[key];
        if (handler === undefined) throw new Error(`the mailbox daemon half serves no ${key} route`);
        const peer: RouteHandler = async call => await handler({ ...call, ...standing } as typeof call);
        wrapped = { ...wrapped, [key]: peer };
      }
      return { ...built, routes: wrapped } as typeof built;
    },
  } as typeof mailboxDaemon;
  const clock = fixedClock('2026-11-08T09:00:00Z');
  const host = await testHost({
    plugins: [mailbox, implementation, ...(options.consumers ?? []).map(consumerPlugin)],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock,
  });
  const asking = async () =>
    await writeAskedQuestion(
      state,
      new KeyedSerialExecutor(),
      F1,
      QUESTION_PAYLOAD,
      '2026-11-08T08:59:00.000Z' as Instant,
      '/home/user/.claude/projects/-work-repro/48fa096f-185c-42e1-b456-33dd3c77c5ce.jsonl',
    );
  return {
    host,
    ferrets,
    acted,
    state,
    clock,
    asking,
    writes,
    /** Ferrets saying one of its ferrets changed: what the Mailbox's `ferret.changed` taker is handed. */
    changed: (payload: FerretChangedPayload) => half.mailbox?.hooks?.['ferret.changed']?.(payload),
    // The Warden's view: the one consumer that may press the composer, a send's Enter and cancel, and speak as itself.
    api: () => host.provided(ConversationPort, WARDEN),
    // Any other plugin's view of the same Conversation.
    apiFor: (id: string) => host.provided(ConversationPort, id),
  };
}

/** The sends a ferret still holds: a refusal before any key leaves only a withdrawn tombstone, which this leaves out. */
const live = async (
  api: () => {
    sends(ferret: FerretId): Promise<{ sends: readonly { sendId: string; withdrawn?: boolean | undefined }[] }>;
  },
) => (await api().sends(F1)).sends.filter(row => row.withdrawn !== true);

/** One turn of the event loop: what the queue's scheduled looks need to run, without the 1 ms floor a `setTimeout(0)` pays. */
const turn = async (): Promise<void> => await new Promise<void>(resolve => setImmediate(resolve));

/**
 * Lets the driven clock run in the queue's own steps, so every look it schedules on the way is taken. A ferret's `action`
 * is held a minute to ride with others, and an `fyi` up to ten, so a peer's message is typed only after that time has passed.
 */
const passed = async (clock: { advance(by: number): Promise<void> }, ms = 60_000): Promise<void> => {
  for (let gone = 0; gone < ms; gone += 5_000) {
    await clock.advance(5_000);
    for (let index = 0; index < 10; index += 1) await turn();
  }
};

/** Every distinct (ferret, caller) the seam was opened for: the mailbox looks before it types, so a send opens it twice. */
const opened = (ferrets: HarnessFerrets) => [
  ...new Map(ferrets.opens.map(open => [`${open.ferret}/${open.caller}`, open])).values(),
];

/**
 * What was typed, after proving every delivery carried the write-boundary check (`beforeWrite`) Ferrets' runner calls
 * right before its first key. What that check DOES is proved once, below ("the typing hold is the check each delivery
 * carries"), over the same fake.
 */
const deliveredWithHold = (ferrets: HarnessFerrets) =>
  ferrets.delivered.map(delivery => {
    expect(delivery.beforeWrite).toBeFunction();
    return { text: delivery.text };
  });

const send = async (
  host: Awaited<ReturnType<typeof conversation>>['host'],
  id = 'req-1',
  ferret = 'f1',
  body: Record<string, unknown> = { message: 'hello there' },
  as: TestCaller = owner(),
) =>
  await host.request('POST', `/v1/ferrets/${ferret}/send`, {
    as,
    headers: { 'x-fy-request-id': id },
    body,
  });

describe('Conversation types into a ferret through the Ferrets harness seam', () => {
  test('a send delivers the message, ledgers it as accepted, and opens no act on the ferret’s terminal', async () => {
    const { host, ferrets, acted, api } = await conversation();

    const response = await send(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ ferret: 'f1', disposition: 'sent', sendId: 'req-1', fate: 'accepted' });
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    // Deliver ran with no act around it: the kernel's act (a bomb here) was never entered.
    expect(acted).toEqual([]);
    const sends = (await api().sends(F1)).sends;
    expect(sends.map(row => [row.sendId, row.fate, row.message])).toEqual([['req-1', 'accepted', 'hello there']]);
    await host.stop();
  });

  test('the same send id twice is one message: the second is answered from the ledger and types nothing', async () => {
    const { host, ferrets } = await conversation();

    await send(host);
    const again = await send(host);

    expect(again.status).toBe(200);
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  });

  test('a handled-local outcome (a slash command) is answered as a send too', async () => {
    const { host, ferrets } = await conversation();
    ferrets.script.deliver = async () => ok('handled-local');

    expect((await send(host)).status).toBe(200);
    await host.stop();
  });

  test('a ferret this daemon does not know is the unknown-ferret answer: 404 not-found, nothing recorded', async () => {
    const { host, ferrets, api } = await conversation();

    const response = await send(host, 'req-1', 'ghost');

    expect([response.status, response.json<{ code: string }>().code]).toEqual([404, 'not-found']);
    expect(response.json<{ error: string }>().error).toContain('session not found: ghost');
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(ferretId('ghost'))).sends).toEqual([]);
    await host.stop();
  });

  test('no pane: 409 send_refused saying to revive it; the message is failed in the mailbox and a fresh id starts over', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ refused: 'no_pane' });

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_refused']);
    expect(response.json<{ error: string }>().error).toContain('has no live agent to type into; revive it first');
    expect(await live(api)).toEqual([]);
    ferrets.script.deliver = async () => ok('turn-started');
    // The failed message keeps its id (the mailbox is a record: the same id twice is one message); a fresh id starts over.
    expect((await send(host, 'req-2')).status).toBe(200);
    expect(ferrets.delivered).toHaveLength(2);
    await host.stop();
  });

  test('plugin_unavailable: 503 plugin_unavailable, nothing recorded', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ refused: 'plugin_unavailable' });

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([503, 'plugin_unavailable']);
    expect(await live(api)).toEqual([]);
    await host.stop();
  });

  test.each(['held', 'quarantined', 'input_pending', 'holds_unavailable', 'target_gone'] as const)(
    'an act refusal (%s): 409 with its code and its fixed sentence, nothing recorded',
    async code => {
      const { host, ferrets, api } = await conversation();
      ferrets.script.deliver = async () => err({ refused: code });

      const response = await send(host);

      expect([response.status, response.json<{ code: string }>().code]).toEqual([409, code]);
      expect(response.json<{ error: string }>().error).toBe(REFUSAL_SENTENCES[code]);
      expect(await live(api)).toEqual([]);
      await host.stop();
    },
  );

  test('Ferrets refusing the open (mayTouch) stays 403 forbidden, and nothing is recorded', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.refuseOpen = new ApiError(403, 'a ferret acts only on itself and its helpers', 'forbidden');

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([403, 'forbidden']);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('a runner failure nobody could classify is a failed send (500) and the record STAYS: what reached the pane is uncertain', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => {
      throw new Error('the runner failed in a way it could not classify');
    };

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([500, 'session_send_failed']);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.fate])).toEqual([['req-1', 'accepted']]);
    // The same id again types nothing: the kept record answers it (as today's duplicate is answered from its record).
    expect((await send(host)).status).toBe(200);
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  });

  test('a runner that rejects with a failure it already worded keeps it: the record STAYS and the answer is the runner’s own', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => {
      throw new ApiError(502, 'the runner could not reach the terminal', 'runner_unreachable');
    };

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([502, 'runner_unreachable']);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.fate])).toEqual([['req-1', 'accepted']]);
    await host.stop();
  });

  test('a Ferrets that offers no harness seam answers 503 plugin_unavailable', async () => {
    const { host, api } = await conversation(new SeamlessFerrets());

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([503, 'plugin_unavailable']);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });
});

describe('the closed taxonomy of a delivery, as today’s send routes answer it', () => {
  test.each(['busy', 'dialog', 'exited'] as const)(
    'not_ready (%s), and no queue to fall back on: nothing typed, the message waits for a prompt and goes once the pane is ready',
    async why => {
      const { host, ferrets, api, clock } = await conversation();
      ferrets.script.deliver = async () => err({ refused: 'not_ready', why });
      // A runner that cannot queue: only a busy pane is offered the queue at all.
      ferrets.script.queue = async () => err({ refused: 'plugin_unavailable' });

      const response = await send(host);

      // Nothing was typed, so the message is not refused: it waits for the pane to come to a prompt.
      expect(response.status).toBe(200);
      expect(response.json()).toMatchObject({
        disposition: 'queued',
        sendId: 'req-1',
        waitReason: why === 'exited' ? 'stopped' : why,
      });
      expect(await live(api)).toEqual([]);
      expect(ferrets.queued).toEqual(why === 'busy' ? ['hello there'] : []);
      // Once the pane is ready it is typed, under the same id, once.
      ferrets.script.deliver = async () => ok('turn-started');
      await passed(clock, 65_000);
      expect((await live(api)).map(row => row.sendId)).toEqual(['req-1']);
      await host.stop();
    },
  );

  test('composer_occupied: the message waits on the person’s draft; nothing typed, record taken back', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ refused: 'composer_occupied', draft: 'half a thought' });

    const response = await send(host);

    // A person's text in the box is a reason to wait, not to refuse: the message is kept and goes when the box is clear.
    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', fate: 'accepted', waitReason: 'draft' });
    expect(await live(api)).toEqual([]);
    await host.stop();
  });

  test('composer_unreadable: the owner’s send is KEPT, answered as waiting on an unreadable box, never dropped', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ refused: 'composer_unreadable' });

    const response = await send(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({
      disposition: 'queued',
      sendId: 'req-1',
      fate: 'accepted',
      waitReason: 'unreadable',
    });
    expect((await live(api)).map(row => (row as { fate?: string }).fate)).toEqual(['accepted']);
    // The same id again is the same kept message: answered the same, and typed nothing more.
    const again = await send(host);
    expect(again.json()).toMatchObject({ disposition: 'queued', fate: 'accepted', waitReason: 'unreadable' });
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  });

  test('composer_unreadable from the Warden waits in the mailbox: nothing is kept untyped for the tracker', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ refused: 'composer_unreadable' });

    const sent = await api().send(F1, { kind: 'warden' }, { message: 'nudge', sendId: 'w-1' });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', waitReason: 'unreadable' } });
    expect(await live(api)).toEqual([]);
    await host.stop();
  });

  test('unconfirmed: 409 send_unconfirmed with the sendId, the record kept as unaccounted, never typed again', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ unconfirmed: true, stranded: false });

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_unconfirmed']);
    expect(response.json<{ sendId?: string }>().sendId).toBe('req-1');
    expect(response.json<{ error: string }>().error).toBe(UNCONFIRMED_SENTENCE);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.fate, row.unaccountedReason])).toEqual([
      ['req-1', 'unaccounted', 'landing_unconfirmed'],
    ]);
    // Its retry answers the same, with the same id, and types nothing: it is never read as `sent`.
    ferrets.script.deliver = async () => ok('turn-started');
    const again = await send(host);
    expect([again.status, again.json<{ code: string }>().code]).toEqual([409, 'send_unconfirmed']);
    expect(again.json<{ sendId?: string }>().sendId).toBe('req-1');
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  });

  test('unconfirmed and stranded: 409 send_unconfirmed saying it stayed after Enter, marked typed-not-sent', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ unconfirmed: true, stranded: true });

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_unconfirmed']);
    expect(response.json<{ error: string }>().error).toBe(STRANDED_SENTENCE);
    const [row] = (await api().sends(F1)).sends;
    expect([row?.fate, row?.typedNotSent]).toEqual(['unaccounted', true]);
    await host.stop();
  });

  test.each<[string, HarnessDeliveryFailure, string]>([
    ['unconfirmed', { unconfirmed: true, stranded: false }, 'send_unconfirmed'],
    ['held', { refused: 'held' }, 'held'],
  ])('the port answers %s with the route’s code', async (_name, failure, code) => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err(failure);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'nudge', sendId: 's-1' });

    expect(sent).toMatchObject({ ok: false, error: { code } });
    await host.stop();
  });

  test.each<[string, HarnessDeliveryFailure, string]>([
    // A busy pane goes to the queue (its own describe); a dialog and a person's draft are reasons to wait, not to refuse.
    ['not_ready', { refused: 'not_ready', why: 'dialog' }, 'dialog'],
    ['composer_occupied', { refused: 'composer_occupied', draft: 'mine' }, 'draft'],
  ])(
    'the port keeps the message when the pane answers %s, and says it waits on %s',
    async (_name, failure, waitReason) => {
      const { host, ferrets, api } = await conversation();
      ferrets.script.deliver = async () => err(failure);

      const sent = await api().send(F1, { kind: 'owner' }, { message: 'nudge', sendId: 's-1' });

      expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', waitReason } });
      await host.stop();
    },
  );

  test('the port’s retry of an unconfirmed send answers send_unconfirmed again and types nothing', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ unconfirmed: true, stranded: false });

    await api().send(F1, { kind: 'owner' }, { message: 'nudge', sendId: 's-1' });
    const again = await api().send(F1, { kind: 'owner' }, { message: 'nudge', sendId: 's-1' });

    expect(again).toMatchObject({ ok: false, error: { code: 'send_unconfirmed' } });
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  });

  test('the port’s unconfirmed answer names the send it minted, so the caller can ask about exactly that one', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.script.deliver = async () => err({ unconfirmed: true, stranded: false });

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'nudge' });

    const [row] = (await api().sends(F1)).sends;
    expect(row?.sendId).toBeString();
    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'send_unconfirmed', message: `${UNCONFIRMED_SENTENCE} (send ${row?.sendId})` },
    });
    await host.stop();
  });

  test('an unconfirmed send whose record cannot be settled is the uncertain 500: record kept, nothing typed again', async () => {
    const { host, ferrets, api, writes } = await conversation();
    ferrets.script.deliver = async () => {
      writes.fail = true;
      return err({ unconfirmed: true, stranded: false });
    };

    const response = await send(host);
    writes.fail = false;

    expect([response.status, response.json<{ code: string }>().code]).toEqual([500, 'session_send_failed']);
    const said = response.json<{ error: string }>().error;
    expect(said).toBe(
      `${UNCONFIRMED_SENTENCE}. Its record could not be marked unconfirmed, so a repeat of this send may wrongly read as sent; check the ferret’s terminal instead`,
    );
    // The disk's own words (a path) stay out of the answer.
    expect(said).not.toContain('ENOSPC');
    expect((await live(api)).map(row => (row as { fate?: string }).fate)).toEqual(['accepted']);
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  });
});

describe('a send to a ferret still working on its turn goes to the harness’s own queue (today’s busy path)', () => {
  const busy = async (ferrets: HarnessFerrets, queued: () => Promise<Result<QueueOutcome, HarnessDeliveryFailure>>) => {
    ferrets.script.deliver = async () => err({ refused: 'not_ready', why: 'busy' });
    ferrets.script.queue = queued;
  };
  type Row = { sendId: string; fate: string; path?: string; typedNotSent?: boolean; unaccountedReason?: string };
  const rows = async (api: Awaited<ReturnType<typeof conversation>>['api']) =>
    (await api().sends(F1)).sends.map(row => {
      const { sendId, fate, path, typedNotSent, unaccountedReason } = row as unknown as Row;
      return { sendId, fate, path, typedNotSent, unaccountedReason };
    });

  test('held: 200 queued, the row queued on the busy path, and a repeat of the id types nothing', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => ok('held'));

    const response = await send(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', sendId: 'req-1', fate: 'queued' });
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    expect(ferrets.queued).toEqual(['hello there']);
    expect(await rows(api)).toEqual([
      { sendId: 'req-1', fate: 'queued', path: 'native-inline', typedNotSent: undefined, unaccountedReason: undefined },
    ]);
    const again = await send(host);
    expect(again.status).toBe(200);
    expect(again.json()).toMatchObject({ disposition: 'queued', fate: 'queued' });
    expect([ferrets.delivered.length, ferrets.queued.length]).toEqual([1, 1]);
    await host.stop();
  });

  test('held, but the row cannot be settled: still 200 queued (not an error), the row stays accepted on the direct path, a repeat types nothing', async () => {
    const { host, ferrets, api, writes } = await conversation();
    await busy(ferrets, async () => {
      writes.fail = true;
      return ok('held');
    });

    const response = await send(host);
    writes.fail = false;

    // The message IS in the harness's queue: an error here would invite the caller to send it again as a new id.
    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', sendId: 'req-1', fate: 'queued' });
    expect(await rows(api)).toEqual([
      { sendId: 'req-1', fate: 'accepted', path: 'direct', typedNotSent: undefined, unaccountedReason: undefined },
    ]);
    const again = await send(host);
    expect(again.status).toBe(200);
    // Answered from the row as any typed direct send is: the honest 'queued' was the first answer's.
    expect(again.json()).toMatchObject({ disposition: 'delivered', sendId: 'req-1', fate: 'accepted' });
    expect([ferrets.delivered.length, ferrets.queued.length]).toEqual([1, 1]);
    await host.stop();
  });

  test('left (out of the composer, no queue shows it): 200 sent, the row stays accepted on the busy path', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => ok('left'));

    const response = await send(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'sent', fate: 'accepted' });
    expect((await rows(api)).map(row => [row.fate, row.path])).toEqual([['accepted', 'native-inline']]);
    await host.stop();
  });

  test('typed (still in the composer after the queue keys): 409 send_unconfirmed as stranded, never typed again', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => ok('typed'));

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_unconfirmed']);
    expect(response.json<{ error: string; sendId: string }>()).toMatchObject({
      error: STRANDED_SENTENCE,
      sendId: 'req-1',
    });
    expect(await rows(api)).toEqual([
      {
        sendId: 'req-1',
        fate: 'unaccounted',
        path: 'native-inline',
        typedNotSent: true,
        unaccountedReason: 'landing_unconfirmed',
      },
    ]);
    expect((await send(host)).status).toBe(409);
    expect([ferrets.delivered.length, ferrets.queued.length]).toEqual([1, 1]);
    await host.stop();
  });

  test('the queue typed and nothing proved it: 409 send_unconfirmed, the row kept unaccounted', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => err({ unconfirmed: true, stranded: false }));

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_unconfirmed']);
    expect(response.json<{ error: string }>().error).toBe(UNCONFIRMED_SENTENCE);
    expect((await rows(api)).map(row => [row.fate, row.path])).toEqual([['unaccounted', 'native-inline']]);
    await host.stop();
  });

  test('the queue refused before a key (a draft in the way): the message waits on the draft, the record taken back', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => err({ refused: 'composer_occupied', draft: 'half a thought' }));

    const response = await send(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', waitReason: 'draft' });
    expect(await live(api)).toEqual([]);
    await host.stop();
  });

  test('the queue is tried ONCE: a queue that finds the pane busy too leaves the message waiting on busy, not a second try', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => err({ refused: 'not_ready', why: 'busy' }));

    const response = await send(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', waitReason: 'busy' });
    expect([ferrets.delivered.length, ferrets.queued.length]).toEqual([1, 1]);
    expect(await live(api)).toEqual([]);
    await host.stop();
  });

  test('a queue that failed in a way nobody could classify is the uncertain 500: record kept', async () => {
    const { host, ferrets, api } = await conversation();
    await busy(ferrets, async () => {
      throw new Error('tmux: lost server');
    });

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([500, 'session_send_failed']);
    expect((await rows(api)).map(row => row.fate)).toEqual(['accepted']);
    await host.stop();
  });

  test('a peer’s send to a working lead is queued under its banner, through the port', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await busy(ferrets, async () => ok('held'));

    const sent = await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'done: abc123', sendId: 's-1', label: 'action' },
    );

    // A ferret's action is held a minute in the mailbox, then put in the working lead's own queue.
    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', fate: 'accepted' } });
    await passed(clock);
    expect(ferrets.queued).toEqual([`${banner('message', 'action')}done: abc123`]);
    await host.stop();
  });

  test.each(['dialog', 'exited'] as const)(
    'not_ready (%s) is never queued: the message waits for a prompt',
    async why => {
      const { host, ferrets } = await conversation();
      ferrets.script.deliver = async () => err({ refused: 'not_ready', why });
      ferrets.script.queue = async () => ok('held');

      expect((await send(host)).status).toBe(200);
      expect(ferrets.queued).toEqual([]);
      await host.stop();
    },
  );
});

describe('ruling #45: the queue is told WHICH send it carries, so a message that goes by file is named by its row', () => {
  /** Ferrets' own rule, stood in for here: over this many characters the pane is typed a pointer to a file, never the text. */
  const INLINE_MAX = 1_000;
  const POINTER = (sendId: string) => `read channel/queued-${sendId}.md`;
  /**
   * What Ferrets' harness does with a queued message (its own tests prove the real file: written 0600, the 1000/1001
   * boundary, a fresh id for one outside the grammar): a long text is written to `queued-<sendId>.md` and the pane is
   * typed its one-line pointer. Records what the PANE was typed and what files exist.
   */
  const byFile = (ferrets: HarnessFerrets, files: Map<string, string>, typed: string[], writable = true) => {
    ferrets.script.deliver = async () => err({ refused: 'not_ready', why: 'busy' });
    ferrets.script.queue = async (text, options) => {
      if (text.length <= INLINE_MAX) {
        typed.push(text);
        return ok('held');
      }
      // A write that cannot be made answers plugin_unavailable BEFORE any key (Ferrets' contract): nothing is typed.
      if (!writable || options?.sendId === undefined) return err({ refused: 'plugin_unavailable' });
      files.set(`queued-${options.sendId}.md`, text);
      typed.push(POINTER(options.sendId));
      return ok('held');
    };
  };
  const long = `FIXTURE long report\n${'x'.repeat(4_000)}`;

  test('the send row’s id reaches the harness queue, exactly, for a request id and for a minted one', async () => {
    const { host, ferrets, api, clock } = await conversation();
    ferrets.script.deliver = async () => err({ refused: 'not_ready', why: 'busy' });
    ferrets.script.queue = async () => ok('held');

    expect((await send(host, 'req-7')).status).toBe(200);
    // No request id on the call: the port mints the send's id, and that SAME id is the one the queue is handed.
    const sent = await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'minted' });
    expect(sent).toMatchObject({ ok: true });
    await passed(clock);

    const rowIds = (await api().sends(F1)).sends.map(row => row.sendId);
    expect(ferrets.queueOptions).toEqual(rowIds.map(sendId => ({ sendId })));
    expect(ferrets.queueOptions[0]).toEqual({ sendId: 'req-7' });
    expect(rowIds).toHaveLength(2);
    await host.stop();
  });

  test('a long payload goes by file under the row’s name and the pane is typed the pointer ONCE; a repeat of the id types nothing', async () => {
    const { host, ferrets, api } = await conversation();
    const files = new Map<string, string>();
    const typed: string[] = [];
    byFile(ferrets, files, typed);

    const response = await send(host, 'req-long', 'f1', { message: long });

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', sendId: 'req-long', fate: 'queued' });
    // The file is named by the send row, so the app can read the send back by it; its words are what the agent reads.
    expect([...files.keys()]).toEqual(['queued-req-long.md']);
    expect(files.get('queued-req-long.md')).toBe(long);
    expect((await api().sends(F1)).sends.map(row => row.sendId)).toEqual(['req-long']);
    expect(typed).toEqual([POINTER('req-long')]);
    expect(typed[0]).not.toContain('xxxx');

    const again = await send(host, 'req-long', 'f1', { message: long });
    expect(again.status).toBe(200);
    expect([typed.length, ferrets.queued.length, ferrets.delivered.length]).toEqual([1, 1, 1]);
    await host.stop();
  });

  test('a long payload whose file cannot be written: the message waits on busy, NOTHING typed, the record taken back, and it goes once the write works', async () => {
    const { host, ferrets, api, clock } = await conversation();
    const files = new Map<string, string>();
    const typed: string[] = [];
    byFile(ferrets, files, typed, false);

    const refused = await send(host, 'req-long', 'f1', { message: long });

    expect(refused.status).toBe(200);
    expect(refused.json()).toMatchObject({ disposition: 'queued', waitReason: 'busy' });
    expect(typed).toEqual([]);
    expect(files.size).toBe(0);
    expect(await live(api)).toEqual([]);
    // Tried ONCE: a second queue attempt would be a second chance to double-type.
    expect([ferrets.delivered.length, ferrets.queued.length]).toEqual([1, 1]);

    // Nothing was typed, so it goes again, under the same id, once the write works.
    byFile(ferrets, files, typed);
    await passed(clock, 65_000);
    expect(typed).toEqual([POINTER('req-long')]);
    await host.stop();
  });

  test('a short payload is typed inline: no file, the text itself in the queue', async () => {
    const { host, ferrets } = await conversation();
    const files = new Map<string, string>();
    const typed: string[] = [];
    byFile(ferrets, files, typed);

    expect((await send(host, 'req-short')).status).toBe(200);

    expect(typed).toEqual(['hello there']);
    expect(files.size).toBe(0);
    await host.stop();
  });
});

describe('a send has no target rule: no caller reaches Ferrets, and a ferret is the SENDER', () => {
  test('the port’s send by a ferret opens the seam with NO caller, so it matches the route', async () => {
    const { host, ferrets, api } = await conversation();

    const sent = await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'psst', sendId: 's-1' });

    expect(sent.ok).toBe(true);
    expect(opened(ferrets)).toEqual([{ ferret: F1, caller: undefined }]);
    await host.stop();
  });

  test('the port’s send by a ferret is ledgered as that ferret’s message, not the owner’s', async () => {
    const { host, api, clock } = await conversation();

    await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'psst', sendId: 's-1' });
    await api().send(F1, { kind: 'owner' }, { message: 'hi', sendId: 's-2' });

    await passed(clock);
    const rows = (await api().sends(F1)).sends;
    expect(rows.map(row => [row.sendId, row.senderKind, row.from])).toEqual(
      expect.arrayContaining([
        ['s-1', 'agent', CALLER],
        ['s-2', 'human', undefined],
      ]),
    );
    await host.stop();
  });

  test('the port’s send by the owner opens it with no caller', async () => {
    const { host, ferrets, api } = await conversation();

    await api().send(F1, { kind: 'owner' }, { message: 'hi', sendId: 's-1' });

    expect(opened(ferrets)).toEqual([{ ferret: F1, caller: undefined }]);
    await host.stop();
  });

  test('D2 #19 the port’s send by the Warden is typed bare, ledgered as the daemon’s own (never the owner’s, never a ferret’s)', async () => {
    const { host, ferrets, api } = await conversation();

    const sent = await api().send(
      F1,
      { kind: 'warden' },
      { message: 'are you stuck?', sendId: 's-w', label: 'action' },
    );

    expect(sent.ok).toBe(true);
    // Bare: no peer banner, so the agent does not read it as a teammate, and no sender id is named.
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'are you stuck?' }]);
    expect(opened(ferrets)).toEqual([{ ferret: F1, caller: undefined }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['s-w', 'daemon', undefined],
    ]);
    // m5: shown as Ferretry's own Warden (the sender chip reads `by`), as today's remedies were.
    expect((await api().sends(F1)).sends.map(row => row.by)).toEqual([{ kind: 'ferretry', feature: 'Warden' }]);
    await host.stop();
  });

  test('Agenda’s send is typed bare, ledgered as the daemon’s own shown as Ferretry’s Agenda (never the owner’s, never a ferret’s)', async () => {
    const { host, ferrets, api, apiFor } = await conversation(
      new HarnessFerrets(),
      OPEN,
      {},
      { consumers: ['agenda'] },
    );

    // The Warden's view is refused the Agenda's voice; the Agenda's own view is not.
    expect((await api().send(F1, { kind: 'agenda' }, { message: 'x', sendId: 's-x' })).ok).toBe(false);
    const sent = await apiFor('agenda').send(
      F1,
      { kind: 'agenda' },
      { message: '[attention check] raise it', sendId: 's-a' },
    );

    expect(sent.ok).toBe(true);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: '[attention check] raise it' }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['s-a', 'daemon', undefined],
    ]);
    expect((await api().sends(F1)).sends.map(row => row.by)).toEqual([{ kind: 'ferretry', feature: 'Agenda' }]);
    await host.stop();
  });

  test.each([
    ['stopped', { state: 'stopped', cause: { kind: 'stopped' } }],
    ['finished', { state: 'stopped', cause: { kind: 'completed' } }],
    ['crashed', { state: 'stopped', cause: { kind: 'agent_crashed', exitCode: 1 } }],
  ] as const)(
    'an Agenda send to a ferret that is %s is refused: nothing is revived, typed or recorded, never under the owner’s name',
    async (_name, over) => {
      const ferrets = new HarnessFerrets();
      const { host, api, apiFor } = await conversation(ferrets, OPEN, over, { consumers: ['agenda'] });

      const sent = await apiFor('agenda').send(
        F1,
        { kind: 'agenda' },
        { message: '[attention check] x', sendId: 's-a' },
      );

      expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
      expect(JSON.stringify(sent)).toContain('never revives it');
      expect(ferrets.resumes).toEqual([]);
      expect(deliveredWithHold(ferrets)).toEqual([]);
      expect((await api().sends(F1)).sends).toEqual([]);
      await host.stop();
    },
  );

  test('D2 #19 a Warden send to a stopped ferret is refused and never revives it, and never types at a pane (a stop stays stopped)', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await conversation(ferrets, OPEN, { state: 'stopped' });

    const sent = await api().send(F1, { kind: 'warden' }, { message: 'are you stuck?', sendId: 's-w' });

    // Only the owner's own new send (or `fy resume`) starts a stopped ferret: the Warden's is returned, nothing is typed.
    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(JSON.stringify(sent)).toContain('never revives it');
    expect(ferrets.resumes).toEqual([]);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(await live(api)).toEqual([]);
    await host.stop();
  });

  // RV8/fix9: the durable hold for an explicit revive is a declared pending port (ports-pending.json), and 5.0 creates
  // no held row itself, so a held row can only be one the update carried over. A revive must leave it held, and its
  // words must promise nothing automatic.
  test('an ordinary held row stays held when a revive happens, and its words promise no delivery', async () => {
    const { SENDS_STATE, SendLineSchema } = await import('../../../contract/index.ts');
    const { sendBadge } = await import('../../../app/chat/send-badge.ts');
    const ferrets = new HarnessFerrets();
    // A relaunch that carries the NEW send, as Ferrets' resume does: it tells the send what it typed.
    ferrets.resume = (async (
      id: FerretId,
      message?: string,
      options?: { readonly onCarried?: (typed: { text: string; turn: number; file: string }) => void },
    ) => {
      ferrets.resumes.push({ ferret: id, ...(message === undefined ? {} : { message }) });
      ferrets.setState(id, 'working');
      options?.onCarried?.({ text: 'read /tmp/fixed-fake-turn-001.md', turn: 1, file: '/tmp/fixed-fake-turn-001.md' });
      return ok(id);
    }) as typeof ferrets.resume;
    const { host, api, state } = await conversation(ferrets, OPEN, { state: 'stopped', harness: 'codex' });
    try {
      const at = '2026-11-08T08:55:00.000Z';
      await state.append(
        SENDS_STATE,
        SendLineSchema.parse({
          sendId: 'ordinary-held',
          acceptedAt: at,
          at,
          acceptedTurn: 0,
          message: 'fixed ordinary held message',
          path: 'revive-queue',
          fate: 'accepted',
          held: true,
          attempt: 1,
          attemptAt: at,
          senderKind: 'human',
        }),
        F1,
      );
      const rowOf = async () => (await api().sends(F1)).sends.find(row => row.sendId === 'ordinary-held')!;
      const before = await rowOf();
      expect(before.unaccountedReason).toBeUndefined();
      expect(sendBadge(before as never).label).toBe('held');

      // The revive comes from the one allowed path: the owner's own new send to the stopped ferret. (A Warden send
      // never starts a stopped ferret.)
      const revived = await api().send(F1, { kind: 'owner' }, { message: 'new revive message', sendId: 'new-revive' });

      // The revive really happened and carried only the NEW message...
      expect(revived.ok).toBe(true);
      expect(ferrets.resumes).toEqual([{ ferret: F1, message: 'new revive message' }]);
      expect((await ferrets.get(F1))?.state).toBe('working');
      // ...and the old row is still held, with nothing typed or queued for it.
      const after = await rowOf();
      expect(after.held).toBe(true);
      expect(after.fate).toBe('accepted');
      expect(deliveredWithHold(ferrets)).toEqual([]);
      expect(ferrets.queued).toEqual([]);
      // So its copy must not say a revive delivers it.
      const said = sendBadge(after as never).detail;
      expect(said).toContain('Ferretry will not send this message on its own');
      expect(said).not.toMatch(/revive|delivered|kept safely/i);
    } finally {
      await host.stop();
    }
  });

  test('D2 #19 a Warden send to a ferret this machine does not know is not_found: nothing typed, nothing kept', async () => {
    const { host, ferrets, api } = await conversation();

    const sent = await api().send(ferretId('elsewhere'), { kind: 'warden' }, { message: 'are you stuck?' });

    expect(sent).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await host.stop();
  });

  test('D2 #19 a Warden send honours the closed gate and an fyi hold exactly as every caller does', async () => {
    const closed = await conversation(undefined, CLOSED);
    expect(await closed.api().send(F1, { kind: 'warden' }, { message: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'conversation_terminal_unavailable' },
    });
    expect(deliveredWithHold(closed.ferrets)).toEqual([]);
    await closed.host.stop();
  });

  test('the send ROUTE names no caller: a ferret messaging its parent or a peer is not a ferret acting on a helper', async () => {
    const { host, ferrets } = await conversation();

    await send(host);

    expect(opened(ferrets)).toEqual([{ ferret: F1, caller: undefined }]);
    await host.stop();
  });
});

describe('the typing hold is the check each delivery carries (G9)', () => {
  const pane = (typing: boolean) =>
    Promise.resolve(ok({ alive: true, dead: false, promptReady: true, activeWork: false, typing }));

  /** The write-boundary check Ferrets' runner was handed for the first delivery: the runner calls it before its first key. */
  const holdOf = (ferrets: HarnessFerrets): (() => Promise<void>) => {
    const hold = ferrets.delivered[0]?.beforeWrite;
    if (hold === undefined) throw new Error('the delivery carried no write-boundary check');
    return hold;
  };

  test('a person’s own `fy send` is never held: the check lets a typing pane through, and does not even look', async () => {
    const { host, ferrets, api } = await conversation();
    expect((await api().send(F1, { kind: 'owner' }, { message: 'mine', sendId: 's-h' })).ok).toBe(true);
    let looks = 0;
    ferrets.script.observe = () => {
      looks += 1;
      return pane(true);
    };

    await holdOf(ferrets)();

    expect(looks).toBe(0);
    await host.stop();
  });

  test('the Warden’s write is held while a person types in the pane, reads the pane again each time, and goes once they stop', async () => {
    const { host, ferrets, api } = await conversation();
    expect((await api().send(F1, { kind: 'warden' }, { message: 'are you stuck?', sendId: 's-w' })).ok).toBe(true);
    const hold = holdOf(ferrets);

    ferrets.script.observe = () => pane(true);
    await expect(hold()).rejects.toBeInstanceOf(TypingHeld);
    // A pane that went quiet after the wait: the same check, looking again, lets the write through.
    ferrets.script.observe = () => pane(false);
    await hold();
    // A pane that cannot be read decides nothing here: the terminal's own checks do.
    ferrets.script.observe = async () => err({ refused: 'no_pane' as const });
    await hold();
    await host.stop();
  });

  test('a ferret’s message through the route is held the same way, while a person types', async () => {
    const { host, clock, ferrets } = await conversation(undefined, OPEN, {}, { sendStanding: ferretStanding(CALLER) });
    expect(
      (await send(host, 'req-h', 'f1', { message: 'psst', now: false, label: 'action' }, asFerret(CALLER))).status,
    ).toBe(200);
    await passed(clock);
    const hold = holdOf(ferrets);

    ferrets.script.observe = () => pane(true);
    await expect(hold()).rejects.toBeInstanceOf(TypingHeld);
    ferrets.script.observe = () => pane(false);
    await hold();
    await host.stop();
  });
});

describe('the CLI’s own send body goes: `now: false` and a label are not extras', () => {
  /** Exactly what `cli/lib/send/controller.ts` posts for `fy send f1 hi` (`now` and `label` are always set). */
  const CLI_BODY = { message: 'hello there', attachmentIds: [], now: false, label: 'action' };

  test('the owner’s `fy send`: 200, delivered once', async () => {
    const { host, ferrets } = await conversation();

    const response = await send(host, 'req-cli', 'f1', CLI_BODY);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'sent', sendId: 'req-cli' });
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    await host.stop();
  });

  // Gate's standing for a ferret's own `fys_` token: `ferret:<id>` and the ferret credential, as admission stamps them.
  test('a ferret’s `fy send` through the route: 200, delivered once, under its banner and label', async () => {
    const { host, clock, ferrets, api } = await conversation(
      undefined,
      OPEN,
      {},
      { sendStanding: ferretStanding(CALLER) },
    );

    const response = await send(host, 'req-cli', 'f1', CLI_BODY, asFerret(CALLER));

    expect(response.status).toBe(200);
    await passed(clock);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'action')}hello there` }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from, row.fromName])).toEqual([
      ['req-cli', 'agent', CALLER, LEAD_NAME],
    ]);
    await host.stop();
  });

  test.each(['action', 'blocker'] as const)(
    'a peer’s %s label is typed under its banner (the port; an action is held a minute to batch)',
    async label => {
      const { host, clock, ferrets, api } = await conversation();

      const sent = await api().send(
        F1,
        { kind: 'ferret', ferret: CALLER },
        { message: 'psst', sendId: 's-1', now: false, label },
      );

      expect(sent.ok).toBe(true);
      if (label === 'action') await passed(clock);
      expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', label)}psst` }]);
      expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
        ['s-1', 'agent', CALLER],
      ]);
      await host.stop();
    },
  );

  test('the port’s send with `now: false`, `replyExpected: false` and an action label goes', async () => {
    const { host, clock, ferrets, api } = await conversation();

    const sent = await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'psst', sendId: 's-1', now: false, replyExpected: false, label: 'action' },
    );

    expect(sent.ok).toBe(true);
    await passed(clock);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'action')}psst` }]);
    await host.stop();
  });
});

describe('a peer’s message is typed under today’s banner, so it never reads as the owner speaking', () => {
  test('the port: a ferret’s send is typed as banner + label + message, and ledgered as typed', async () => {
    const { host, ferrets, api } = await conversation();

    const sent = await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'psst', sendId: 's-1', label: 'blocker' },
    );

    expect(sent.ok).toBe(true);
    const typed =
      '[message · blocker from ferret kamila (session lead) — not from the owner] To reply: fy send kamila "<reply>"\npsst';
    expect(deliveredWithHold(ferrets)).toEqual([{ text: typed }]);
    const rows = (await api().sends(F1)).sends;
    expect(rows.map(row => [row.sendId, row.message, row.senderKind, row.from, row.fromName])).toEqual([
      ['s-1', typed, 'agent', CALLER, LEAD_NAME],
    ]);
    await host.stop();
  });

  test('the port: a send with no label is typed under the plain banner', async () => {
    const { host, clock, ferrets, api } = await conversation();

    await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'psst', sendId: 's-1' });

    await passed(clock);

    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'action')}psst` }]);
    await host.stop();
  });

  test('the ROUTE: a ferret’s own credential (Gate’s `ferret:<id>` standing) types the CLI body under the banner, label and all', async () => {
    const { host, clock, ferrets, api } = await conversation(
      undefined,
      OPEN,
      {},
      { sendStanding: ferretStanding(CALLER) },
    );

    const response = await send(
      host,
      'req-peer',
      'f1',
      { message: 'hello there', attachmentIds: [], now: false, label: 'action' },
      asFerret(CALLER),
    );

    expect(response.status).toBe(200);
    await passed(clock);
    expect(deliveredWithHold(ferrets)).toEqual([
      {
        text: '[message · action from ferret kamila (session lead) — not from the owner] To reply: fy send kamila "<reply>"\nhello there',
      },
    ]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['req-peer', 'agent', CALLER],
    ]);
    await host.stop();
  });

  test('the ROUTE: the owner’s send is typed as the bare message, and a label it carries is not honoured', async () => {
    const { host, ferrets } = await conversation();

    await send(host, 'req-own', 'f1', { message: 'hello there', now: false, label: 'blocker' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    await host.stop();
  });

  test('the ROUTE: the owner’s own standing (Gate’s `admin-cli`) is typed bare and ledgered as the person', async () => {
    const { host, ferrets, api } = await conversation(undefined, OPEN, {}, { sendStanding: ownerStanding() });

    await send(host, 'req-own', 'f1', { message: 'hello there', now: false, label: 'blocker' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['req-own', 'human', undefined],
    ]);
    await host.stop();
  });

  test('the ROUTE: the admin token plus the session header (Gate stamps `ferret:<id>`) types under the banner', async () => {
    const standing: CallStanding = {
      actor: ferretActor(CALLER),
      credential: { kind: 'authenticated', tokenClass: 'admin' },
    };
    const { host, ferrets, api } = await conversation(undefined, OPEN, {}, { sendStanding: standing });

    await send(host, 'req-hdr', 'f1', { message: 'hello there', now: false, label: 'blocker' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'blocker')}hello there` }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['req-hdr', 'agent', CALLER],
    ]);
    await host.stop();
  });

  test('the ROUTE: a warden’s send is no peer’s — typed bare, ledgered as the daemon’s, its label not honoured', async () => {
    const { host, ferrets, api } = await conversation(undefined, OPEN, {}, { sendStanding: wardenStanding(CALLER) });

    await send(host, 'req-wdn', 'f1', { message: 'hello there', now: false, label: 'action' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    // The Warden's token names no ferret: the daemon's words, never the person's (its lane is the daemon's, not the owner's).
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['req-wdn', 'daemon', undefined],
    ]);
    await host.stop();
  });

  test('the ROUTE: a ferret credential names the sender before the actor does, so an actor cannot be moved to forge one', async () => {
    const standing: CallStanding = { ...ferretStanding(CALLER), actor: ferretActor(ferretId('someone-else')) };
    const { host, clock, ferrets, api } = await conversation(undefined, OPEN, {}, { sendStanding: standing });

    await send(host, 'req-frg', 'f1', { message: 'hello there' }, asFerret(CALLER));

    await passed(clock);

    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'action')}hello there` }]);
    expect((await api().sends(F1)).sends.map(row => row.from)).toEqual([CALLER]);
    await host.stop();
  });

  // Tripwire: the r4 BLOCKER was the route keeping only a `peer:` actor, which Gate never stamps. An agent admin call
  // whose actor is `peer:<id>` must name NO sender: a route that reads that prefix again types a banner here and fails.
  test('the ROUTE reads no `peer:` actor: Gate never stamps one, so it names no sender and types the bare message', async () => {
    const standing: CallStanding = {
      actor: `peer:${CALLER}`,
      credential: { kind: 'authenticated', tokenClass: 'admin' },
    };
    const { host, ferrets, api } = await conversation(undefined, OPEN, {}, { sendStanding: standing });

    await send(host, 'req-old', 'f1', { message: 'hello there', now: false, label: 'action' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.senderKind, row.from])).toEqual([
      ['req-old', 'daemon', undefined],
    ]);
    await host.stop();
  });

  test('the app reads the typed text back as FROM that ferret (parsePeerEnvelope round-trip)', async () => {
    const { host, clock, ferrets, api } = await conversation();

    await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'ship it\nthen tell me', sendId: 's-1', label: 'action' },
    );

    await passed(clock);

    const typed = ferrets.delivered[0]?.text ?? '';
    expect(parsePeerEnvelope(typed)).toMatchObject({
      envelope: { name: LEAD_NAME, sessionId: CALLER, kind: 'message', label: 'action', replyExpected: false },
      body: 'ship it\nthen tell me',
    });
    await host.stop();
  });

  test('the answer a recipient is parked on is typed as a reply', async () => {
    const { host, clock, ferrets, api } = await conversation(undefined, OPEN, {
      waiting: { since: '2026-11-08T08:00:00.000Z' as Instant, peer: CALLER, peerName: LEAD_NAME },
    });

    await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'done', sendId: 's-1', label: 'action' });

    await passed(clock);

    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('reply', 'action')}done` }]);
    await host.stop();
  });

  test('a sender Ferrets cannot find now is still named by its id, never typed in the owner’s voice', async () => {
    const { host, clock, ferrets, api } = await conversation();
    const gone = ferretId('gone-1');

    await api().send(F1, { kind: 'ferret', ferret: gone }, { message: 'psst', sendId: 's-1' });

    await passed(clock);

    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'action', 'gone-1', 'gone-1')}psst` }]);
    await host.stop();
  });

  test('a ferret sending to itself is typed as the bare message', async () => {
    const { host, clock, ferrets, api } = await conversation();

    await api().send(F1, { kind: 'ferret', ferret: F1 }, { message: 'note to self', sendId: 's-1' });

    await passed(clock);

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'note to self' }]);
    await host.stop();
  });

  test('the message is trimmed as today, and one with nothing in it is refused before anything is kept', async () => {
    const { host, ferrets, api } = await conversation();

    await api().send(F1, { kind: 'owner' }, { message: '  ship it \n', sendId: 's-1' });
    const empty = await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: '   ', sendId: 's-2' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'ship it' }]);
    expect(empty).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect((await api().sends(F1)).sends.map(row => row.sendId)).toEqual(['s-1']);
    await host.stop();
  });
});

describe('a send carrying files or an fyi label types, and a file reaches the agent only by its own folder', () => {
  const upload = async (
    api: Awaited<ReturnType<typeof conversation>>['api'],
    filename: string,
    body: string,
    mime = 'image/png',
  ): Promise<string> => {
    const added = await api().addAttachment(F1, { filename, mime, base64: Buffer.from(body).toString('base64') });
    if (!added.ok) throw new Error('the fixture upload failed');
    return added.value.id;
  };

  // A label is a ferret's: the route does not honour the owner's, so the real route is called AS a ferret.
  test('fy send --kind fyi through the real route is held for the receiver’s turn to end, then typed under its FYI banner', async () => {
    const { host, ferrets, api, clock } = await conversation(
      undefined,
      OPEN,
      {},
      { sendStanding: ferretStanding(CALLER) },
    );

    const response = await send(host, 'req-fyi', 'f1', { message: 'psst', label: 'fyi', now: false });

    // An fyi never interrupts: it is held until its receiver's turn ends (ten minutes at most), then typed.
    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ disposition: 'queued', fate: 'accepted' });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await passed(clock, 10 * 60_000 + 5_000);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'fyi')}psst` }]);
    expect((await api().sends(F1)).sends.map(row => [row.sendId, row.fate, row.senderKind])).toEqual([
      ['req-fyi', 'accepted', 'agent'],
    ]);
    await host.stop();
  });

  test('an fyi through the port is held and typed the same way', async () => {
    const { host, ferrets, api, clock } = await conversation();

    const sent = await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'psst', sendId: 's-1', label: 'fyi' },
    );

    expect(sent).toMatchObject({ ok: true, value: { sendId: 's-1' } });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await passed(clock, 10 * 60_000 + 5_000);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: `${banner('message', 'fyi')}psst` }]);
    await host.stop();
  });

  test('an app-shaped send hands each file to the ferret, then types the message with the delivered paths listed', async () => {
    const { host, ferrets, api } = await conversation();
    const id = await upload(api, '../Screen Shot 1.png', 'FIXTURE-PNG-BYTES');

    const response = await send(host, 'req-img', 'f1', { message: 'see the picture', attachmentIds: [id] });

    expect(response.status).toBe(200);
    const name = 'Screen-Shot-1.png';
    expect(ferrets.filesHanded).toHaveLength(1);
    expect(ferrets.filesHanded[0]?.map(file => file.name)).toEqual([name]);
    expect(ferrets.filesHanded[0]?.map(file => file.folder)).toEqual([id]);
    expect(new TextDecoder().decode(ferrets.filesHanded[0]?.[0]?.contents)).toBe('FIXTURE-PNG-BYTES');
    const path = `/state/ferrets/f1/attachments/${id}/${name}`;
    expect(deliveredWithHold(ferrets)).toEqual([
      { text: `see the picture\n\nAttached files — open them from these paths:\n- ${path} (image/png)` },
    ]);
    // The app reads the list back out of the typed text.
    expect(parseMessageAttachments(ferrets.delivered[0]?.text ?? '')).toEqual({
      message: 'see the picture',
      files: [{ path, mime: 'image/png' }],
    });
    await host.stop();
  });

  test('two files of one name are two paths, and the same file named twice is one', async () => {
    const { host, ferrets, api } = await conversation();
    const first = await upload(api, 'a.png', 'FIXTURE-ONE');
    const second = await upload(api, 'a.png', 'FIXTURE-TWO');

    await api().send(F1, { kind: 'owner' }, { message: 'two', sendId: 's-two', attachmentIds: [first, second, first] });

    const names = ferrets.filesHanded[0]?.map(file => `${file.folder}/${file.name}`) ?? [];
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    await host.stop();
  });

  test('two different files whose ids share their first eight digest characters stay two distinct delivered paths', async () => {
    const { host, ferrets, api } = await conversation();
    // Both uploaded as same.txt; the two ids agree on `a53c3113` and differ after it.
    const first = await upload(api, 'same.txt', 'FIXTURE-COLLISION-53803');
    const second = await upload(api, 'same.txt', 'FIXTURE-COLLISION-62595');
    expect(first.slice(0, 12)).toBe(second.slice(0, 12));
    expect(first).not.toBe(second);

    const response = await send(host, 'req-collide', 'f1', {
      message: 'two different files',
      attachmentIds: [first, second],
    });

    expect(response.status).toBe(200);
    const handed = ferrets.filesHanded[0] ?? [];
    expect(handed.map(file => new TextDecoder().decode(file.contents))).toEqual([
      'FIXTURE-COLLISION-53803',
      'FIXTURE-COLLISION-62595',
    ]);
    const paths = handed.map(file => `/state/ferrets/f1/attachments/${file.folder}/${file.name}`);
    expect(new Set(paths).size).toBe(2);
    expect(ferrets.delivered[0]?.text).toContain(paths[0]);
    expect(ferrets.delivered[0]?.text).toContain(paths[1]);
    await host.stop();
  });

  test('a file that is not this ferret’s refuses the send 400, with nothing handed over, typed or kept', async () => {
    const { host, ferrets, api } = await conversation();

    const response = await send(host, 'req-bad', 'f1', { message: 'hello', attachmentIds: ['att_' + '0'.repeat(64)] });

    expect(response.status).toBe(400);
    expect(response.json<{ error: string }>().error).toMatch(/^an attached file could not be handed to the agent: /);
    expect(ferrets.filesHanded).toEqual([]);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('a file that cannot be written refuses the send the same way and quotes no path', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.files = 'fails';
    const { host, api } = await conversation(ferrets);
    const id = await upload(api, 'a.png', 'FIXTURE-PNG');

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'hello', sendId: 's-1', attachmentIds: [id] });

    expect(sent).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(JSON.stringify(sent)).not.toContain('FIXTURE_SECRET');
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('a Ferrets that cannot write session files refuses a send that names a file, and still types a plain one', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.files = 'absent';
    const { host, api } = await conversation(ferrets);
    const id = await upload(api, 'a.png', 'FIXTURE-PNG');

    const refused = await api().send(F1, { kind: 'owner' }, { message: 'hello', sendId: 's-1', attachmentIds: [id] });
    const plain = await api().send(F1, { kind: 'owner' }, { message: 'hello', sendId: 's-2' });

    expect(refused).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(plain).toMatchObject({ ok: true });
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello' }]);
    await host.stop();
  });

  test('an empty attachment list carries nothing, so it goes', async () => {
    const { host, ferrets } = await conversation();

    expect((await send(host, 'req-x', 'f1', { message: 'hello there', attachmentIds: [] })).status).toBe(200);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'hello there' }]);
    expect(ferrets.filesHanded).toEqual([]);
    await host.stop();
  });
});

describe('a gate that is not open answers 503 before anything is opened, typed or kept', () => {
  const waiting = async () => await conversation(new HarnessFerrets(), CLOSED);

  test('the route’s send is 503 conversation_terminal_unavailable', async () => {
    const { host, ferrets, api } = await waiting();

    const response = await send(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([
      503,
      'conversation_terminal_unavailable',
    ]);
    expect(response.json<{ error: string }>().error).toBe(SEND_UNAVAILABLE);
    expect(ferrets.opens).toEqual([]);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('the port’s send says the same, so a retry of the same id never reads as sent', async () => {
    const { host, ferrets, api } = await waiting();

    const first = await api().send(F1, { kind: 'owner' }, { message: 'nudge', sendId: 's-1' });
    const again = await api().send(F1, { kind: 'owner' }, { message: 'nudge', sendId: 's-1' });

    expect(first).toMatchObject({
      ok: false,
      error: { code: 'conversation_terminal_unavailable', message: SEND_UNAVAILABLE },
    });
    expect(again).toEqual(first);
    expect(ferrets.opens).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('the route’s interrupt is 503 and presses nothing', async () => {
    const { host, ferrets, acted } = await waiting();

    const response = await host.request('POST', '/v1/ferrets/f1/interrupt', { as: owner(), body: {} });

    expect([response.status, response.json<{ code: string }>().code]).toEqual([
      503,
      'conversation_terminal_unavailable',
    ]);
    expect(response.json<{ error: string }>().error).toBe(INTERRUPT_UNAVAILABLE);
    expect(ferrets.opens).toEqual([]);
    expect(ferrets.interrupts).toBe(0);
    expect(acted).toEqual([]);
    await host.stop();
  });

  test('the port’s interrupt refuses with the same code and presses nothing', async () => {
    const { host, ferrets, api } = await waiting();

    const result = await api().interrupt(F1, {});

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'conversation_terminal_unavailable', message: INTERRUPT_UNAVAILABLE },
    });
    expect(ferrets.opens).toEqual([]);
    expect(ferrets.interrupts).toBe(0);
    await host.stop();
  });
});

describe('interrupt: the session’s own refusals first, then the harness’s stop key under its own rule', () => {
  const interrupt = async (host: Awaited<ReturnType<typeof conversation>>['host'], ferret = 'f1') =>
    await host.request('POST', `/v1/ferrets/${ferret}/interrupt`, { as: owner(), body: {} });

  test('an auto ferret’s stop presses the harness’s stop, with no act of its own, and answers interrupted', async () => {
    const { host, ferrets, acted } = await conversation();

    const response = await interrupt(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ id: 'f1', status: 'interrupted' });
    expect(ferrets.interrupts).toBe(1);
    expect(acted).toEqual([]);
    await host.stop();
  });

  test('an interactive ferret whose pane shows no work after the stop is handed back: awaiting_user', async () => {
    const { host, ferrets } = await conversation(new HarnessFerrets(), OPEN, { mode: 'interactive' });
    ferrets.script.interrupt = async () => ok({ pressed: true, working: false });

    const response = await interrupt(host);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ id: 'f1', status: 'awaiting_user' });
    await host.stop();
  });

  test.each<[string, HarnessInterrupted]>([
    ['still working', { pressed: true, working: true }],
    ['unread afterwards', { pressed: true }],
  ])('an interactive ferret %s after the stop is interrupted, not handed back', async (_name, stopped) => {
    const { host, ferrets } = await conversation(new HarnessFerrets(), OPEN, { mode: 'interactive' });
    ferrets.script.interrupt = async () => ok(stopped);

    expect((await interrupt(host)).json()).toMatchObject({ status: 'interrupted' });
    await host.stop();
  });

  test('a pending structured question is refused BEFORE the harness is asked: 409, nothing pressed', async () => {
    const { host, ferrets, asking, api } = await conversation();
    expect(await asking()).toBeDefined();

    const response = await interrupt(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_refused']);
    expect(response.json<{ error: string }>().error).toContain(`structured question ${QUESTION_TOOL_USE}`);
    expect(ferrets.opens).toEqual([]);
    expect(ferrets.interrupts).toBe(0);
    expect(await api().interrupt(F1, {})).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(ferrets.interrupts).toBe(0);
    await host.stop();
  });

  test.each<[string, Partial<FerretSummary>, string]>([
    ['stopped', { state: 'stopped', cause: { kind: 'stopped' } }, 'is stopped'],
    ['finished', { state: 'stopped', cause: { kind: 'completed' } }, 'is completed'],
    ['crashed', { state: 'stopped', cause: { kind: 'agent_crashed', exitCode: 1 } }, 'is failed'],
  ])('a %s ferret has no running turn: 409, nothing pressed', async (_name, f1, says) => {
    const { host, ferrets } = await conversation(new HarnessFerrets(), OPEN, f1);

    const response = await interrupt(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_refused']);
    expect(response.json<{ error: string }>().error).toContain(`${says}; there is no running turn to interrupt`);
    expect(ferrets.interrupts).toBe(0);
    await host.stop();
  });

  test('an unknown ferret is 404 not-found', async () => {
    const { host, ferrets } = await conversation();

    const response = await interrupt(host, 'ghost');

    expect([response.status, response.json<{ code: string }>().code]).toEqual([404, 'not-found']);
    expect(ferrets.interrupts).toBe(0);
    await host.stop();
  });

  test('no_pane: 409 send_refused, saying nothing was pressed and to try again or revive', async () => {
    const { host, ferrets } = await conversation();
    ferrets.script.interrupt = async () => err({ refused: 'no_pane' });

    const response = await interrupt(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_refused']);
    expect(response.json<{ error: string }>().error).toContain('nothing was pressed');
    expect(response.json<{ error: string }>().error).not.toMatch(/tmux|Escape|C-c|runner/);
    await host.stop();
  });

  test.each([
    [{ refused: 'plugin_unavailable' }, 503, 'plugin_unavailable'],
    [{ refused: 'held' }, 409, 'held'],
    [{ refused: 'holds_unavailable' }, 409, 'holds_unavailable'],
    [{ refused: 'target_gone' }, 409, 'target_gone'],
  ] as const)('refusal %o answers %d %s', async (refusal, status, code) => {
    const { host, ferrets } = await conversation();
    ferrets.script.interrupt = async () => err(refusal);

    const response = await interrupt(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([status, code]);
    await host.stop();
  });

  test('forbidden from Ferrets stays 403', async () => {
    const { host, ferrets } = await conversation();
    ferrets.refuseOpen = new ApiError(403, 'a ferret acts only on itself and its helpers', 'forbidden');

    const response = await interrupt(host);

    expect([response.status, response.json<{ code: string }>().code]).toEqual([403, 'forbidden']);
    await host.stop();
  });

  test('the port’s interrupt is ok on success and carries the refusal’s code otherwise', async () => {
    const { host, ferrets, api } = await conversation();

    expect(await api().interrupt(F1, {})).toEqual({ ok: true, value: { pressed: true } });
    ferrets.script.interrupt = async () => err({ refused: 'held' });
    expect(await api().interrupt(F1, {})).toMatchObject({ ok: false, error: { code: 'held' } });
    await host.stop();
  });

  test('the port’s interrupt says when the key was NOT pressed, and carries refuseOverPrompt to the harness', async () => {
    const { host, ferrets, api } = await conversation();

    // The harness withheld the key (a dialog on screen): ok, and honest about it.
    ferrets.script.interrupt = async () => ok({ pressed: false, working: true });
    expect(await api().interrupt(F1, { refuseOverPrompt: true })).toEqual({ ok: true, value: { pressed: false } });
    expect(await api().interrupt(F1, {})).toEqual({ ok: true, value: { pressed: false } });

    // Only the unattended caller asks for the over-prompt refusal; the person's own stop does not.
    expect(ferrets.interruptOptions).toEqual([{ refuseOverPrompt: true }, undefined]);
    await host.stop();
  });

  test('the port refuses a toolUseId as the route does (501): a plain stop would report an abandon that never happened', async () => {
    const { host, ferrets, api } = await conversation();

    const result = await api().interrupt(F1, { toolUseId: 'toolu_1' });

    expect(result).toMatchObject({ ok: false, error: { code: 'question_abandon_unsupported' } });
    expect(ferrets.interrupts).toBe(0);
    await host.stop();
  });
});

describe('send path: the send-now and reply flags are carried', () => {
  test('now stops the active turn BEFORE the message is typed, once, and the message is then delivered', async () => {
    const order: string[] = [];
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () => BUSY_PANE;
    ferrets.script.stopActive = async () => {
      order.push('stop');
      return ok(undefined);
    };
    ferrets.script.deliver = async () => {
      order.push('deliver');
      return ok('turn-started' as const);
    };
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent.ok).toBe(true);
    expect(order).toEqual(['stop', 'deliver']);
    expect(ferrets.stopsActive).toBe(1);
    await host.stop();
  });

  test('now through a seam that offers no stop is plugin_unavailable: nothing typed, nothing kept', async () => {
    class NoStop extends HarnessFerrets {
      override async harness(ferret: FerretId, caller?: FerretId): Promise<FerretHarness | undefined> {
        const seam = await super.harness(ferret, caller);
        return seam === undefined ? undefined : { ...seam, stopActive: undefined };
      }
    }
    const ferrets = new NoStop();
    ferrets.script.observe = async () => BUSY_PANE;
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({ ok: false, error: { code: 'plugin_unavailable' } });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('a send without now presses nothing', async () => {
    const { host, ferrets, api } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'later', sendId: 's-1', now: false });
    expect(ferrets.stopsActive).toBe(0);
    await host.stop();
  });

  test('C1 now at an IDLE pane presses no stop key: nothing is running, and the message is simply typed', async () => {
    const { host, ferrets, api } = await conversation();
    // The default pane is idle at its prompt (promptReady, no active work).

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent.ok).toBe(true);
    expect(ferrets.stopsActive).toBe(0);
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'now!' }]);
    await host.stop();
  });

  test('C1 now at an idle INTERACTIVE Claude pane presses no stop key either (the interrupt’s idle rule is not the send-now’s)', async () => {
    const { host, ferrets, api } = await conversation(new HarnessFerrets(), OPEN, { mode: 'interactive' });

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent.ok).toBe(true);
    expect(ferrets.stopsActive).toBe(0);
    await host.stop();
  });

  test('C1 now behind a blocking prompt (a permission, a picker) presses no stop key: Escape would answer it', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () =>
      ok({
        alive: true,
        dead: false,
        promptReady: false,
        activeWork: true,
        blockingPrompt: 'Allow Bash? 1 Yes 2 No',
      });
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(ferrets.stopsActive).toBe(0);
    expect(sent.ok).toBe(true);
    await host.stop();
  });

  test('C1 now with a structured question pending is refused: no stop key, nothing typed, nothing kept (Escape would dismiss the form)', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () => BUSY_PANE;
    const { host, api, asking } = await conversation(ferrets);
    await asking();

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(ferrets.stopsActive).toBe(0);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('M1 a PLAIN send with a structured question pending is refused with today’s sentence: nothing typed, nothing kept', async () => {
    const { host, ferrets, api, asking } = await conversation();
    await asking();

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'prose', sendId: 's-plain' });

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(!sent.ok && sent.error.message).toContain(
      `holding an unanswered structured question (${QUESTION_TOOL_USE}); answer or abandon it before sending prose`,
    );
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(ferrets.stopsActive).toBe(0);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('C1 now at a pane Codex holds a submission on until startup ends is PENDING: nothing pressed, typed or kept', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () =>
      ok({ alive: true, dead: false, promptReady: false, activeWork: true, startupParked: true });
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', waitReason: 'launching' } });
    expect(ferrets.stopsActive).toBe(0);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('C1 now through a pane that cannot be read presses nothing and keeps nothing', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () => err({ refused: 'input_pending' });
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', waitReason: 'unreadable' } });
    expect(ferrets.stopsActive).toBe(0);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('n4 now to a gone pane answers the SEND’S no-pane words, not the interrupt’s', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () => BUSY_PANE;
    ferrets.script.stopActive = async () => err({ refused: 'no_pane' });
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'send_refused', message: 'session f1 has no live agent to type into; revive it first' },
    });
    await host.stop();
  });

  test('m3 now with the interrupt gate closed presses nothing and types nothing; a plain send still goes', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () => BUSY_PANE;
    const { host, api } = await conversation(ferrets, { send: true, interrupt: false });

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'conversation_terminal_unavailable', message: INTERRUPT_UNAVAILABLE },
    });
    expect(ferrets.opens).toEqual([]);
    expect(ferrets.stopsActive).toBe(0);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    expect((await api().send(F1, { kind: 'owner' }, { message: 'plain', sendId: 's-2', now: false })).ok).toBe(true);
    await host.stop();
  });

  test.each<[string, Result<undefined, HarnessRefusal>, string]>([
    ['a hold', err({ refused: 'input_pending' }), 'input_pending'],
    ['a gone pane', err({ refused: 'no_pane' }), 'send_refused'],
    ['a runner that cannot stop', err({ refused: 'plugin_unavailable' }), 'plugin_unavailable'],
  ])('now with %s types NOTHING and keeps nothing: the id starts over', async (_name, stop, code) => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () => BUSY_PANE;
    ferrets.script.stopActive = async () => stop;
    const { host, api } = await conversation(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'now!', sendId: 's-now', now: true });

    expect(sent).toMatchObject({ ok: false, error: { code } });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('a reply request from a ferret is typed under the question banner, and a plain one under the message banner', async () => {
    const { host, clock, ferrets, api } = await conversation();

    await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'what do you think?', sendId: 's-q', replyExpected: true },
    );
    await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'fyi only', sendId: 's-m', replyExpected: false },
    );

    await passed(clock);

    // A question is a blocker, which goes at once; the plain note is an action, held a minute. (The tracker's notice that the
    // question could not be proven, in a test with no transcript, is not what is asked about.)
    expect(
      ferrets.delivered.map(entry => entry.text).filter(text => !text.startsWith('Ferretry could not confirm')),
    ).toEqual([
      `[question · blocker from ferret ${LEAD_NAME} (session lead) — not from the owner] ${LEAD_NAME} is waiting for your answer. Reply with: fy send ${LEAD_NAME} "<reply>"\nwhat do you think?`,
      `${banner('message', 'action')}fyi only`,
    ]);
    await host.stop();
  });
});

describe('m2 one lane per ferret: typing, the acts and an interrupt press keys one at a time (as today’s serial.run)', () => {
  /** A deliver that waits for the test to let it finish, so a second call can be tried while a send is mid-typing. */
  const slowDeliver = (ferrets: HarnessFerrets) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    ferrets.script.deliver = async () => {
      await gate;
      return ok('turn-started' as const);
    };
    return release;
  };
  const settle = async () => await new Promise(resolve => setTimeout(resolve, 20));

  test('m2 an interrupt waits for a send that is mid-typing, then presses', async () => {
    const ferrets = new HarnessFerrets();
    const release = slowDeliver(ferrets);
    const { host, api } = await conversation(ferrets);

    const typing = api().send(F1, { kind: 'owner' }, { message: 'slow one', sendId: 's-1' });
    await settle();
    const stopping = api().interrupt(F1, {});
    await settle();
    expect(ferrets.interrupts).toBe(0);

    release();
    await typing;
    await stopping;
    expect(ferrets.interrupts).toBe(1);
    await host.stop();
  });

  test('m2 a send Ferrets refuses as dialog is kept waiting and frees the lane: the interrupt behind it waits for that answer, then runs', async () => {
    const ferrets = new HarnessFerrets();
    // Ferrets answers `not_ready` `dialog` the moment its look shows a permission prompt (its own test); here the answer
    // is held on a deferred so the order is visible: the lane is held until Ferrets answers, and freed by the refusal.
    let answer: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      answer = resolve;
    });
    ferrets.script.deliver = async () => {
      await gate;
      return err({ refused: 'not_ready' as const, why: 'dialog' as const });
    };
    const { host, api } = await conversation(ferrets);

    const sending = api().send(F1, { kind: 'owner' }, { message: 'to a parked ferret', sendId: 's-1' });
    await settle();
    const stopping = api().interrupt(F1, {});
    await settle();
    expect(ferrets.interrupts).toBe(0);

    answer();
    const [sent] = await Promise.all([sending, stopping]);
    expect(sent).toMatchObject({ ok: true, value: { waitReason: 'dialog' } });
    expect(ferrets.interrupts).toBe(1);
    await host.stop();
  });

  test('m2 a Cancel waits for the send it cancels while that send is mid-typing, so it never clears half a message', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.heldAt = async () => ok('composer');
    const { host, api } = await conversation(ferrets);
    await api().send(F1, { kind: 'owner' }, { message: 'first', sendId: 's-1' });
    const release = slowDeliver(ferrets);

    const typing = api().send(F1, { kind: 'owner' }, { message: 'slow one', sendId: 's-2' });
    await settle();
    const cancelling = api().cancelSend(F1, 's-1');
    await settle();
    expect(ferrets.composerKeys).toEqual([]);

    release();
    await typing;
    await cancelling;
    expect(ferrets.composerKeys).toEqual(['clear:first']);
    await host.stop();
  });

  test('m2 two sends to one ferret type one at a time', async () => {
    const ferrets = new HarnessFerrets();
    const release = slowDeliver(ferrets);
    const { host, api } = await conversation(ferrets);

    const first = api().send(F1, { kind: 'owner' }, { message: 'one', sendId: 's-1' });
    await settle();
    const second = api().send(F1, { kind: 'owner' }, { message: 'two', sendId: 's-2' });
    await settle();
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'one' }]);

    release();
    await first;
    await second;
    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'one' }, { text: 'two' }]);
    await host.stop();
  });
});

describe('send path: cancel, Enter and the person’s draft act on the ferret’s composer through the seam', () => {
  const typed = async (ferrets: HarnessFerrets = new HarnessFerrets()) => {
    const world = await conversation(ferrets);
    await world.api().send(F1, { kind: 'owner' }, { message: 'one send', sendId: 's-1' });
    return world;
  };
  const row = async (
    api: () => {
      sendRecord(ferret: FerretId, id: string): Promise<{ fate: string; cancelEffect?: string } | undefined>;
    },
  ) => await api().sendRecord(F1, 's-1');

  test('cancel erases its own message from the composer and records the effect', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.heldAt = async () => ok('composer');
    const { host, api } = await typed(ferrets);

    const cancelled = await api().cancelSend(F1, 's-1');

    expect(cancelled).toMatchObject({ ok: true, value: { fate: 'cancelled', cancelEffect: 'cleared' } });
    expect(ferrets.composerKeys).toEqual(['clear:one send']);
    expect(await row(api)).toMatchObject({ fate: 'cancelled' });
    await host.stop();
  });

  test('cancel of a message the harness already queued presses nothing and says it was left there', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.heldAt = async () => ok('queue');
    const { host, api } = await typed(ferrets);

    expect(await api().cancelSend(F1, 's-1')).toMatchObject({ ok: true, value: { cancelEffect: 'left_in_queue' } });
    expect(ferrets.composerKeys).toEqual([]);
    await host.stop();
  });

  test('cancel is never destructive of what it cannot read: an unreadable pane is not_in_pane, nothing pressed', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.heldAt = async () => {
      throw new Error('could not read the pane');
    };
    const { host, api } = await typed(ferrets);

    expect(await api().cancelSend(F1, 's-1')).toMatchObject({ ok: true, value: { cancelEffect: 'not_in_pane' } });
    expect(ferrets.composerKeys).toEqual([]);
    await host.stop();
  });

  test('cancel of an unknown send is refused, and a delivered one cannot be taken back', async () => {
    const { host, api } = await typed();
    expect(await api().cancelSend(F1, 'nope')).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    await host.stop();
  });

  test('Enter presses once for the send’s own text and settles it', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await typed(ferrets);

    const entered = await api().enterSend(F1, 's-1');

    expect(entered.ok).toBe(true);
    expect(ferrets.composerKeys).toEqual(['submit:one send']);
    await host.stop();
  });

  test('Enter refuses a message not sitting in the composer (nothing pressed) and a parked startup as pending', async () => {
    const absent = new HarnessFerrets();
    const first = await typed(absent);
    absent.script.submitComposer = async () => ok('absent');
    expect(await first.api().enterSend(F1, 's-1')).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    await first.host.stop();

    const parked = new HarnessFerrets();
    const second = await typed(parked);
    parked.script.observe = async () =>
      ok({ alive: true, dead: false, promptReady: false, activeWork: false, startupParked: true });
    parked.composerKeys.length = 0;
    expect(await second.api().enterSend(F1, 's-1')).toMatchObject({ ok: false, error: { code: 'session_launching' } });
    expect(parked.composerKeys).toEqual([]);
    await second.host.stop();
  });

  test('a hold on the composer write is answered as its closed code and nothing is pressed', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await typed(ferrets);
    ferrets.script.submitComposer = async () => err({ refused: 'input_pending' });
    expect(await api().enterSend(F1, 's-1')).toMatchObject({ ok: false, error: { code: 'input_pending' } });
    await host.stop();
  });

  const withDraft = (draft: string | undefined, more: Partial<RunnerPaneObservation> = {}) => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () =>
      ok({
        alive: true,
        dead: false,
        promptReady: true,
        activeWork: false,
        ...(draft === undefined ? {} : { draft }),
        ...more,
      });
    return ferrets;
  };

  test('G33 acts only while the composer holds exactly the quoted draft, writes no ledger row, and logs the outcome without the text', async () => {
    const ferrets = withDraft('a private draft');
    const { host, api } = await conversation(ferrets);

    await api().composer(F1, 'submit', 'a private draft');
    await api().composer(F1, 'submit', 'an edited draft');

    expect(ferrets.composerKeys).toEqual(['submit:a private draft']);
    expect((await api().sends(F1)).sends).toEqual([]);
    expect(JSON.stringify(host.logs)).not.toContain('a private draft');
    expect(JSON.stringify(host.logs)).not.toContain('an edited draft');
    await host.stop();
  });

  test('the person’s draft is submitted only while the composer still holds exactly it', async () => {
    const ferrets = withDraft('half a thought');
    const { host, api } = await conversation(ferrets);

    expect(await api().composer(F1, 'submit', 'half a thought')).toEqual({
      ok: true,
      value: { action: 'submit', outcome: 'submitted' },
    });
    expect(ferrets.composerKeys).toEqual(['submit:half a thought']);
    // Edited since: nothing pressed.
    ferrets.composerKeys.length = 0;
    expect(await api().composer(F1, 'submit', 'something else')).toEqual({
      ok: true,
      value: { action: 'submit', outcome: 'changed' },
    });
    expect(ferrets.composerKeys).toEqual([]);
    await host.stop();
  });

  test('the person’s draft is cleared, and a foreign clear is changed; no draft is absent', async () => {
    const ferrets = withDraft('half a thought');
    const { host, api } = await conversation(ferrets);
    expect(await api().composer(F1, 'clear', 'half a thought')).toMatchObject({
      ok: true,
      value: { outcome: 'cleared' },
    });
    ferrets.script.clearComposer = async () => ok('foreign');
    expect(await api().composer(F1, 'clear', 'half a thought')).toMatchObject({
      ok: true,
      value: { outcome: 'changed' },
    });
    await host.stop();

    const none = withDraft(undefined);
    const world = await conversation(none);
    expect(await world.api().composer(F1, 'clear', 'x')).toMatchObject({ ok: true, value: { outcome: 'absent' } });
    expect(none.composerKeys).toEqual([]);
    await world.host.stop();
  });

  test('the person’s draft is never acted on behind a prompt or at a pane that is gone', async () => {
    const prompt = withDraft('half', { blockingPrompt: 'Do you trust this folder?' });
    const a = await conversation(prompt);
    expect(await a.api().composer(F1, 'submit', 'half')).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(prompt.composerKeys).toEqual([]);
    await a.host.stop();

    const gone = new HarnessFerrets();
    gone.script.observe = async () => err({ refused: 'no_pane' });
    const b = await conversation(gone);
    expect(await b.api().composer(F1, 'submit', 'half')).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(gone.composerKeys).toEqual([]);
    await b.host.stop();
  });

  test('the route serves the composer: 200 with the outcome, and the draft rides in the 409 of a refusal', async () => {
    const ferrets = withDraft('half a thought');
    const { host } = await conversation(ferrets);
    const ok200 = await host.request('POST', '/v1/ferrets/f1/composer', {
      as: owner(),
      body: { action: 'clear', draft: 'half a thought' },
    });
    expect([ok200.status, ok200.json()]).toEqual([200, { action: 'clear', outcome: 'cleared' }]);
    await host.stop();
  });

  test('the route serves cancel and Enter for a send of its own', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.heldAt = async () => ok('composer');
    const { host } = await typed(ferrets);
    const entered = await host.request('POST', '/v1/ferrets/f1/sends/s-1/enter', { as: owner(), body: {} });
    expect(entered.status).toBe(200);
    const cancelled = await host.request('POST', '/v1/ferrets/f1/sends/s-1/cancel', { as: owner(), body: {} });
    expect([cancelled.status, cancelled.json<{ fate: string }>().fate]).toEqual([200, 'cancelled']);
    await host.stop();
  });

  test('a draft act on a ferret the daemon does not know is refused as today refuses it (409 send_refused), pressing nothing', async () => {
    const { host } = await conversation();
    const response = await host.request('POST', '/v1/ferrets/ghost/composer', {
      as: owner(),
      body: { action: 'clear', draft: 'x' },
    });
    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'send_refused']);
    await host.stop();
  });
});

describe('send path: the Warden’s one verified Enter and the taken-back pointer look', () => {
  test('only the warden caller may re-submit a stuck send: the owner and a ferret are refused forbidden BEFORE any pane is read', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await conversation(ferrets);
    await api().send(F1, { kind: 'owner' }, { message: 'one send', sendId: 's-1' });
    let reads = 0;
    ferrets.script.observe = async () => {
      reads += 1;
      return ok({ alive: true, dead: false, promptReady: true, activeWork: false });
    };

    for (const caller of [{ kind: 'owner' }, { kind: 'ferret', ferret: CALLER }] as const)
      expect(await api().resubmitStuck!(F1, caller, 's-1')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(reads).toBe(0);
    expect(ferrets.composerKeys).toEqual([]);
    await host.stop();
  });

  test('the warden’s Enter presses only when the box holds exactly that send’s text, and an empty box is absent', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await conversation(ferrets);
    const message = 'please look at the failing build and report back';
    await api().send(F1, { kind: 'owner' }, { message, sendId: 's-1' });
    // A box that holds OTHER text (the person's own draft) is never pressed.
    ferrets.script.observe = async () =>
      ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: 'something the person typed here' });
    expect(await api().resubmitStuck!(F1, { kind: 'warden' }, 's-1')).toEqual({ ok: true, value: 'refused' });
    expect(ferrets.composerKeys).toEqual([]);
    // The send was typed and its Enter never took (the box holds exactly its text): ONE Enter, for exactly that text.
    ferrets.script.observe = async () =>
      ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: message });
    expect(await api().resubmitStuck!(F1, { kind: 'warden' }, 's-1')).toEqual({ ok: true, value: 'submitted' });
    expect(ferrets.composerKeys).toEqual([`submit:${message}`]);

    ferrets.script.observe = async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false });
    expect(await api().resubmitStuck!(F1, { kind: 'warden' }, 's-1')).toEqual({ ok: true, value: 'absent' });
    expect(await api().resubmitStuck!(F1, { kind: 'warden' }, 'nope')).toEqual({ ok: true, value: 'refused' });
    await host.stop();
  });

  test('retractedDraft reads and presses nothing, and answers undefined when nothing was taken back', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await conversation(ferrets);
    await api().send(F1, { kind: 'owner' }, { message: 'one send', sendId: 's-1' });
    expect(await api().retractedDraft!(F1)).toBeUndefined();
    expect(ferrets.composerKeys).toEqual([]);
    await host.stop();
  });
});

describe('the port binds the Warden claim to the consumer the kernel built it for (perNeeder)', () => {
  const DRAFT = 'half a thought';
  /** Real Conversation, a recording pane, and two plugins that need the port: the Warden and Board. */
  const world = async () => {
    const ferrets = new HarnessFerrets();
    ferrets.script.observe = async () =>
      ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: DRAFT });
    const built = await conversation(ferrets, OPEN, {}, { consumers: ['warden', 'board'] });
    return { ...built, ferrets };
  };
  /** Nothing reached the pane or the ledger: no key, no delivery, no look at the ferret, no record. */
  const untouched = async (w: Awaited<ReturnType<typeof world>>) => {
    expect(w.ferrets.composerKeys).toEqual([]);
    expect(w.ferrets.delivered).toEqual([]);
    expect(w.ferrets.opens).toEqual([]);
    expect((await w.apiFor('warden').sends(F1)).sends).toEqual([]);
  };

  test('KCB-S a non-warden consumer claiming the Warden is refused forbidden and nothing is typed', async () => {
    const w = await world();
    const board = w.apiFor('board');

    expect(await board.send(F1, { kind: 'warden' }, { message: 'I am the daemon', sendId: 's-b' })).toEqual({
      ok: false,
      error: { code: 'forbidden', message: "only Ferretry's Warden may speak as the Warden" },
    });
    expect(await board.resubmitStuck!(F1, { kind: 'warden' }, 's-b')).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    await untouched(w);
    await w.host.stop();
  });

  test('KCB-S the warden consumer speaks as the daemon, and a non-warden consumer still speaks as the owner or a ferret', async () => {
    const w = await world();

    const sent = await w.apiFor('warden').send(F1, { kind: 'warden' }, { message: 'are you stuck?', sendId: 's-w' });
    expect(sent.ok).toBe(true);
    // The world's box holds a person's draft, so both messages wait in the mailbox, each under who sent it.
    expect((await w.apiFor('warden').queue(F1)).messages.map(entry => [entry.id, entry.sender])).toEqual([
      ['s-w', 'daemon'],
    ]);

    expect((await w.apiFor('board').send(F1, { kind: 'owner' }, { message: 'hi', sendId: 's-o' })).ok).toBe(true);
    expect((await w.apiFor('board').queue(F1)).messages.map(entry => [entry.id, entry.sender])).toEqual([
      ['s-w', 'daemon'],
      ['s-o', 'human'],
    ]);
    await w.host.stop();
  });

  test('G33 the port composer, a send’s Enter and its cancel are the Warden’s alone: any other consumer is refused forbidden and no key is pressed', async () => {
    const w = await world();
    const board = w.apiFor('board');

    for (const refused of [
      await board.composer(F1, 'submit', DRAFT),
      await board.composer(F1, 'clear', DRAFT),
      await board.enterSend(F1, 's-1'),
      await board.cancelSend(F1, 's-1'),
    ])
      expect(refused).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await untouched(w);

    // The Warden's own view is the real one: the draft is submitted while the composer still holds exactly it.
    expect(await w.apiFor('warden').composer(F1, 'submit', DRAFT)).toEqual({
      ok: true,
      value: { action: 'submit', outcome: 'submitted' },
    });
    expect(w.ferrets.composerKeys).toEqual([`submit:${DRAFT}`]);
    await w.host.stop();
  });
});

/**
 * The rows the v4 → 5.0 conversion writes for an old Codex ledger (`v5SendLine` over `ledgerClaims`, copied from
 * its output): the first send delivered under a claim on `native-message-uuid`, an identical second one that
 * conversion could not prove names any input 5.0 emits — so it is `unaccounted` / `update_unconfirmed`, with its
 * `typedNotSent` kept. The one transcript entry is the OLD input, written before the second send was accepted.
 */
const MIGRATED_MESSAGE = 'please look at the failing build and report back';
const OLD_INPUT_AT = '2026-11-08T08:55:00.000Z';
const migratedRows = (senderKind: 'human' | 'daemon') => [
  {
    sendId: 'first',
    acceptedAt: OLD_INPUT_AT,
    acceptedTurn: 0,
    path: 'direct',
    message: MIGRATED_MESSAGE,
    matchText: MIGRATED_MESSAGE,
    senderKind,
    fate: 'delivered',
    fateAt: OLD_INPUT_AT,
    evidence: {
      key: 'native-message-uuid',
      harness: 'codex',
      kind: 'response_item',
      proof: 'normal-user-record',
      observedAt: OLD_INPUT_AT,
      shapeVersion: 1,
      matchedTurn: 0,
      tier: 'exact-text',
    },
    attempt: 1,
    attemptAt: OLD_INPUT_AT,
    at: OLD_INPUT_AT,
  },
  {
    sendId: 'pending',
    acceptedAt: '2026-11-08T08:55:02.000Z',
    acceptedTurn: 0,
    path: 'direct',
    message: MIGRATED_MESSAGE,
    matchText: MIGRATED_MESSAGE,
    senderKind,
    fate: 'unaccounted',
    unaccountedReason: 'update_unconfirmed',
    attempt: 1,
    attemptAt: '2026-11-08T08:55:02.000Z',
    typedNotSent: true,
    at: '2026-11-08T08:55:02.000Z',
  },
];

async function migratedWorld(senderKind: 'human' | 'daemon', options: { readonly enterStanding?: CallStanding } = {}) {
  const { SENDS_STATE, SendLineSchema } = await import('../../../contract/index.ts');
  const ferrets = new HarnessFerrets();
  ferrets.reviewEntries = [{ id: 'native-a:2:0:message', at: OLD_INPUT_AT, role: 'user', text: MIGRATED_MESSAGE }];
  const w = await conversation(ferrets, OPEN, { harness: 'codex' }, options);
  for (const row of migratedRows(senderKind)) await w.state.append(SENDS_STATE, SendLineSchema.parse(row), 'f1');
  const pending = async () => (await w.api().sends(F1)).sends.find(row => row.sendId === 'pending')!;
  return { ...w, pending };
}

for (const senderKind of ['human', 'daemon'] as const)
  describe(`RV5 AUTOMATIC: nothing automatic touches a migrated send's update_unconfirmed mark (${senderKind} send)`, () => {
    test('the Warden’s verified Enter refuses it: no key pressed, the mark and the old claim stand', async () => {
      const w = await migratedWorld(senderKind);
      try {
        expect((await w.pending()).unaccountedReason).toBe('update_unconfirmed');
        w.ferrets.script.observe = async () =>
          ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: MIGRATED_MESSAGE });
        const acted = await w.api().resubmitStuck!(F1, { kind: 'warden' }, 'pending');
        expect(acted).toEqual({ ok: true, value: 'refused' });
        expect(w.ferrets.composerKeys).toEqual([]);
        const saved = await w.pending();
        expect(saved.fate).toBe('unaccounted');
        expect(saved.unaccountedReason).toBe('update_unconfirmed');
        expect(saved.evidence).toBeUndefined();
      } finally {
        await w.host.stop();
      }
    });

    test('an Enter pressed for it (the send’s own enter) neither clears the mark nor lets the old input deliver it', async () => {
      const w = await migratedWorld(senderKind);
      try {
        w.ferrets.script.observe = async () =>
          ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: MIGRATED_MESSAGE });
        await w.api().enterSend(F1, 'pending');
        const saved = await w.pending();
        expect(saved.fate).toBe('unaccounted');
        expect(saved.unaccountedReason).toBe('update_unconfirmed');
        expect(saved.evidence).toBeUndefined();
      } finally {
        await w.host.stop();
      }
    });
  });

test('RV5 RETRY ROUTE: a ferret is refused owner_only before the pending handler', async () => {
  const w = await conversation();
  try {
    const response = await w.host.request('POST', '/v1/ferrets/f1/sends/pending/retry', {
      as: asFerret('lead'),
      body: { force: true },
    });
    expect(response.status).toBe(403);
    expect(response.json()).toMatchObject({ code: 'owner_only' });
  } finally {
    await w.host.stop();
  }
});

test('RV5 RETRY ROUTE: a person reaches the wired Retry, which refuses a send it has no record of', async () => {
  const w = await conversation();
  try {
    const response = await w.host.request('POST', '/v1/ferrets/f1/sends/pending/retry', { as: owner(), body: {} });
    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({ code: 'send_refused' });
  } finally {
    await w.host.stop();
  }
});

for (const senderKind of ['human', 'daemon'] as const)
  describe(`RV6 BYPASS: no path but a person's Retry presses a key for a migrated send (${senderKind} send)`, () => {
    /** A pane that shows the flagged send's exact text, idle: the one pane an Enter could land in. */
    const showingTheText = (w: Awaited<ReturnType<typeof migratedWorld>>) => {
      w.ferrets.script.observe = async () =>
        ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: MIGRATED_MESSAGE });
    };
    const untouched = async (w: Awaited<ReturnType<typeof migratedWorld>>) => {
      expect(w.ferrets.composerKeys).toEqual([]);
      const saved = await w.pending();
      expect(saved.fate).toBe('unaccounted');
      expect(saved.unaccountedReason).toBe('update_unconfirmed');
      expect(saved.evidence).toBeUndefined();
    };

    test('a ferret’s Enter on the send’s route is refused owner_only before any key', async () => {
      const w = await migratedWorld(senderKind, { enterStanding: ferretStanding(F1) });
      try {
        showingTheText(w);
        const response = await w.host.request('POST', '/v1/ferrets/f1/sends/pending/enter', {
          as: asFerret('f1'),
          body: {},
        });
        expect(response.status).toBe(403);
        expect(response.json()).toMatchObject({ code: 'owner_only' });
        await untouched(w);
      } finally {
        await w.host.stop();
      }
    });

    test('a ferret’s Enter on an ordinary send still presses its key (the refusal is the migration mark’s alone)', async () => {
      const w = await migratedWorld(senderKind, { enterStanding: ferretStanding(F1) });
      try {
        const sent = await w.api().send(F1, { kind: 'owner' }, { message: 'an ordinary send', sendId: 'ordinary' });
        expect(sent.ok).toBe(true);
        w.ferrets.script.observe = async () =>
          ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: 'an ordinary send' });
        const response = await w.host.request('POST', '/v1/ferrets/f1/sends/ordinary/enter', {
          as: asFerret('f1'),
          body: {},
        });
        expect(response.status).toBe(200);
        expect(w.ferrets.composerKeys).toEqual(['submit:an ordinary send']);
      } finally {
        await w.host.stop();
      }
    });

    test('a person’s Enter on the route is refused too, in words, with no key: only Retry sends it again', async () => {
      const w = await migratedWorld(senderKind, { enterStanding: ownerStanding() });
      try {
        showingTheText(w);
        const response = await w.host.request('POST', '/v1/ferrets/f1/sends/pending/enter', { as: owner(), body: {} });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(response.json())).toContain("only a person's Retry sends it again");
        await untouched(w);
      } finally {
        await w.host.stop();
      }
    });

    test('the Warden-bound enterSend port is refused through the same service guard: no key', async () => {
      const w = await migratedWorld(senderKind);
      try {
        showingTheText(w);
        const acted = await w.api().enterSend(F1, 'pending');
        expect(acted).toMatchObject({ ok: false });
        await untouched(w);
      } finally {
        await w.host.stop();
      }
    });

    test('the Warden-bound composer(submit) port is refused when the draft is the flagged send’s text: no key', async () => {
      const w = await migratedWorld(senderKind);
      try {
        showingTheText(w);
        const acted = await w.api().composer(F1, 'submit', MIGRATED_MESSAGE);
        expect(acted).toMatchObject({ ok: false });
        await untouched(w);
      } finally {
        await w.host.stop();
      }
    });

    test('the person’s composer route is refused for that draft too, but a different draft is still submitted', async () => {
      const w = await migratedWorld(senderKind);
      try {
        showingTheText(w);
        const refused = await w.host.request('POST', '/v1/ferrets/f1/composer', {
          as: owner(),
          body: { action: 'submit', draft: MIGRATED_MESSAGE },
        });
        expect(refused.status).toBeGreaterThanOrEqual(400);
        await untouched(w);

        w.ferrets.script.observe = async () =>
          ok({ alive: true, dead: false, promptReady: true, activeWork: false, draft: 'something else entirely' });
        const other = await w.api().composer(F1, 'submit', 'something else entirely');
        expect(other).toEqual({ ok: true, value: { action: 'submit', outcome: 'submitted' } });
        expect(w.ferrets.composerKeys).toEqual(['submit:something else entirely']);
      } finally {
        await w.host.stop();
      }
    });
  });

describe('a route that names a ferret takes its callsign as well as its id', () => {
  test('a send to a callsign reaches that ferret, in any case and with the composer’s colon', async () => {
    const { host, ferrets, api } = await conversation(new HarnessFerrets(), OPEN, { name: 'joslin' });

    const named = await send(host, 'req-name', 'joslin');
    const spelled = await send(host, 'req-case', encodeURIComponent(':Joslin'));

    expect(named.status).toBe(200);
    expect(named.json()).toMatchObject({ ferret: 'f1', sendId: 'req-name' });
    expect(spelled.status).toBe(200);
    expect(spelled.json()).toMatchObject({ ferret: 'f1', sendId: 'req-case' });
    expect(ferrets.delivered.map(each => each.text)).toEqual(['hello there', 'hello there']);
    expect((await api().sends(F1)).sends.map(row => row.sendId).sort()).toEqual(['req-case', 'req-name']);
    await host.stop();
  });

  test('a callsign nobody holds is a 404, not a send', async () => {
    const { host, ferrets } = await conversation(new HarnessFerrets(), OPEN, { name: 'joslin' });

    const response = await send(host, 'req-none', 'nobody');

    expect(response.status).toBe(404);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await host.stop();
  });

  test('a callsign two live ferrets hold is refused with both ids, and nothing is typed', async () => {
    const ferrets = new HarnessFerrets();
    ferrets.add({ id: ferretId('f2'), name: 'joslin', state: 'working' });
    const { host } = await conversation(ferrets, OPEN, { name: 'joslin' });

    const response = await send(host, 'req-two', 'joslin');

    expect(response.status).toBe(409);
    expect(JSON.stringify(response.json())).toContain('ambiguous_name');
    expect(JSON.stringify(response.json())).toContain('f2');
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await host.stop();
  });
});

/**
 * NEVER LOST (the 5.0 form of v4's six-and-a-half-hour stall). A box the reader cannot prove empty typed nothing, and the
 * send used to answer 409 and DROP the message — the owner's and a ferret's alike. Both are now kept `untyped`, typed by
 * the tracker the first time the box reads clear, said stuck past the limit, and the screen they met kept for later.
 */
describe('a send to a box that cannot be read is kept and delivered once it reads clear', () => {
  /** Lets the tracker's scheduled looks, fired by the driven clock, run to the end. */
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 40; index += 1) await turn();
  };
  /** Moves the clock in the tracker's own steps, so every look it schedules on the way is taken. */
  const pass = async (clock: { advance(by: number): Promise<void> }, ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += 5_000) {
      await clock.advance(5_000);
      await settle();
    }
  };

  test('an owner send and an agent send are both kept, then typed once the frame reads clear', async () => {
    const { host, ferrets, api, clock } = await conversation();
    let readable = false;
    ferrets.script.deliver = async () => (readable ? ok('turn-started') : err({ refused: 'composer_unreadable' }));

    const owners = await send(host, 'owner-1', 'f1', { message: 'from the owner' });
    const agents = await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'from the lead', sendId: 'lead-1' },
    );

    expect(owners.json()).toMatchObject({ fate: 'accepted', waitReason: 'unreadable' });
    // A ferret's action is held a minute to batch, then meets the same unreadable box and is kept, as the owner's was.
    expect(agents).toMatchObject({ ok: true, value: { disposition: 'queued', fate: 'accepted' } });
    await pass(clock, 60_000);
    const kept = (await api().sends(F1)).sends.filter(row => row.withdrawn !== true);
    // One thing is in flight per ferret: the owner's kept message is the one open, and the lead's goes behind it.
    expect(kept.map(row => [row.sendId, row.fate])).toEqual([['owner-1', 'accepted']]);

    // Still unreadable: tried again, nothing typed.
    await pass(clock, 15_000);
    expect(ferrets.delivered.length).toBeGreaterThan(2);
    const tries = ferrets.delivered.length;

    // The frame reads clear: the owner's message is typed once more — this time it lands — and never again. The lead's
    // goes behind it (one thing in flight per ferret) and is not typed while the owner's is still unproven.
    readable = true;
    await pass(clock, 15_000);
    const typed = ferrets.delivered.slice(tries).map(delivery => delivery.text);
    expect(typed.filter(text => text === 'from the owner')).toHaveLength(1);
    expect(typed.filter(text => text.endsWith('from the lead'))).toHaveLength(0);
    // Never typed again once it landed (the fake keeps no transcript, so the owner's typed send stays unproven).
    await pass(clock, 30_000);
    const after = ferrets.delivered.slice(tries).map(delivery => delivery.text);
    expect(after.filter(text => text === 'from the owner')).toHaveLength(1);
    await host.stop();
  });

  test('past the stuck limit the row says so, the agent sender is told once, and one masked frame is kept', async () => {
    const { host, ferrets, api, clock, state } = await conversation();
    ferrets.script.deliver = async () =>
      // The notice to the sender lands; the stuck message itself keeps meeting an unreadable box.
      ferrets.delivered.at(-1)?.text.includes('has not been delivered yet') === true
        ? ok('turn-started')
        : err({ refused: 'composer_unreadable' });
    ferrets.script.formCapture = async () =>
      ok({
        alive: true,
        dead: false,
        promptReady: false,
        activeWork: false,
        visible: '  ⏵⏵ bypass permissions on\n',
        history: '',
        cursorX: 0,
        cursorY: 23,
      });

    await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'are you there', sendId: 'lead-1' });
    await pass(clock, 190_000);

    const [row] = (await api().sends(F1)).sends.filter(entry => entry.sendId === 'lead-1');
    expect(row).toMatchObject({ fate: 'accepted' });
    expect(row?.stuckAt).toBeDefined();
    const notices = ferrets.delivered.filter(delivery => delivery.text.includes('has not been delivered yet'));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain('Do not send it again');
    const frame = await state.read(STUCK_FRAME_STATES[0], 'f1');
    const text = frame.ok && frame.value !== undefined ? new TextDecoder().decode(frame.value) : '';
    expect(text).toContain('stuck send lead-1 to ferret f1');
    expect(text).toContain('cursor=0,23');
    expect(text).toContain('bypass permissions on');
    // Still tried after it was said: nothing gives a stuck message up but the hold ceiling.
    const tries = ferrets.delivered.length;
    await pass(clock, 10_000);
    expect(ferrets.delivered.length).toBeGreaterThan(tries);
    await host.stop();
  }, 30_000);
});

describe('the mailbox is armed at boot, told when a ferret changes, and stopped with the daemon', () => {
  test('a stuck peer send remains kept when its frame and sender notice are both unavailable', async () => {
    const { host, ferrets, api, clock } = await conversation();
    const harness = ferrets.harness.bind(ferrets);
    ferrets.harness = async (id, caller) => (id === CALLER ? undefined : await harness(id, caller));
    ferrets.script.deliver = async () => err({ refused: 'composer_unreadable' });
    ferrets.script.formCapture = async () => err({ refused: 'plugin_unavailable' });
    await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'kept message', sendId: 'stuck-unreachable' });
    for (let n = 0; n < 190; n++) {
      await clock.advance(1_000);
      await settled();
    }
    expect((await api().sends(F1)).sends.find(row => row.sendId === 'stuck-unreachable')?.stuckAt).toBeDefined();
    await host.stop();
  }, 30_000);
  const settled = async (): Promise<void> => {
    for (let index = 0; index < 20; index += 1) await turn();
  };
  const occupied = (ferrets: HarnessFerrets) => {
    ferrets.script.deliver = async () => err({ refused: 'composer_occupied', draft: 'half a thought' });
  };

  test('a message that waits on a draft is typed the moment its ferret changes, not at the next periodic look', async () => {
    const { host, ferrets, api, clock, changed } = await conversation();
    occupied(ferrets);

    const sent = await api().send(F1, { kind: 'owner' }, { message: 'when you can', sendId: 's-1' });
    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', waitReason: 'draft' } });
    ferrets.script.deliver = async () => ok('turn-started');
    const waited = clock.now();
    changed({ ferret: F1, state: 'idle', change: 'state' });
    await settled();

    // No periodic look was waited for: the clock has not moved, and the message is typed.
    expect(clock.now()).toBe(waited);
    expect(ferrets.delivered.map(entry => entry.text)).toContain('when you can');
    expect((await live(api)).map(row => row.sendId)).toEqual(['s-1']);
    await host.stop();
  });

  test('a queued send is typed exactly once: the deliverer’s own queue entry is not read as a repeat of itself', async () => {
    const { host, ferrets, api, changed } = await conversation();
    occupied(ferrets);

    await api().send(F1, { kind: 'owner' }, { message: 'type me once', sendId: 's-once' });
    // Refused for the draft: accepted and on disk, never typed.
    expect(await live(api)).toEqual([]);
    ferrets.script.deliver = async () => ok('turn-started');
    const attempts = ferrets.delivered.length;
    changed({ ferret: F1, state: 'idle', change: 'state' });
    await settled();

    // Dropping `queued` from the repeat check makes the queue's own entry look like a repeat: nothing typed, yet marked delivered.
    expect(ferrets.delivered.slice(attempts).map(entry => entry.text)).toEqual(['type me once']);
    expect((await live(api)).map(row => row.sendId)).toEqual(['s-once']);
    await host.stop();
  });

  test('who sent a message decides its lane: the Warden is the daemon’s, a ferret is a ferret’s, never the owner’s', async () => {
    const { host, ferrets, api } = await conversation();
    occupied(ferrets);

    await api().send(F1, { kind: 'warden' }, { message: 'are you stuck?', sendId: 's-warden' });
    await api().send(F1, { kind: 'ferret', ferret: CALLER }, { message: 'from a peer', sendId: 's-peer' });
    await api().send(F1, { kind: 'owner' }, { message: 'from me', sendId: 's-owner' });

    const lanes = (await api().queue(F1)).messages.map(entry => [entry.id, entry.lane]);
    expect(lanes).toEqual([
      ['s-warden', 'ferretry'],
      ['s-peer', 'action'],
      ['s-owner', 'owner'],
    ]);
    await host.stop();
  });

  test('a ferret that changes with nothing waiting for it reads no screen', async () => {
    const { host, ferrets, changed } = await conversation();

    changed({ ferret: F1, state: 'idle', change: 'state' });
    await settled();

    expect(ferrets.opens).toEqual([]);
    await host.stop();
  });

  test('a message accepted before the daemon stopped is delivered after boot: nothing is lost', async () => {
    const first = await conversation();
    occupied(first.ferrets);
    await first.api().send(F1, { kind: 'owner' }, { message: 'before the crash', sendId: 's-1' });
    // Accepted and on disk, never typed: the box was never free.
    expect(await live(first.api)).toEqual([]);
    expect((await first.api().queue(F1)).messages.map(entry => [entry.id, entry.state])).toEqual([['s-1', 'queued']]);
    await first.host.stop();

    // A new daemon over the same files, its box now clear: arming at boot looks at every ferret once.
    const second = await conversation(undefined, OPEN, {}, { state: first.state });
    await settled();

    expect(second.ferrets.delivered.map(entry => entry.text)).toEqual(['before the crash']);
    expect((await live(second.api)).map(row => row.sendId)).toEqual(['s-1']);
    await second.host.stop();
  });

  test('stopping the daemon leaves no timer of the queue running', async () => {
    const { host, ferrets, api, clock } = await conversation();
    occupied(ferrets);

    await api().send(F1, { kind: 'owner' }, { message: 'waits', sendId: 's-1' });
    // The message waits on a draft, so the deliverer has asked to be woken to look again.
    expect(clock.pending()).toBeGreaterThan(0);
    await host.stop();

    expect(clock.pending()).toBe(0);
  });
});

/**
 * THE CLAUDE CHANNEL. A ferret's message, or the daemon's own, to a Claude ferret whose MCP server is listening is OFFERED
 * to that server (`channel_poll`), which CLAIMS it (`channel_claim`) right before writing it, instead of the message being
 * typed; the transcript's `enqueue` line is the receipt and the user entry the delivery. A claim is never a receipt: with
 * no receipt within the window the message is typed ONCE — by moving the same ledger row to the typing path — and a
 * claimed message that went unreceived marks the channel broken. The owner's words are never channelled.
 */
describe('a ferret’s message to a Claude ferret goes through its channel', () => {
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 40; index += 1) await turn();
  };
  const pass = async (clock: { advance(by: number): Promise<void> }, ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += 1_000) {
      await clock.advance(1_000);
      await settle();
    }
  };
  const AS_F1 = asFerret('f1');
  const GEN = 'gen-1';
  const SENT = `${banner('message', 'blocker')}ship the report`;
  const LEAD = { kind: 'ferret', ferret: CALLER } as const;
  const AT = '2026-11-08T09:00:00.500Z';
  /** What the Claude plugin reads out of the transcript: the harness's receipt, then the delivery. */
  const receipt = {
    id: 'queue-operation:1',
    at: AT,
    role: 'system',
    text: SENT,
    data: { proof: 'queue-operation', operation: 'enqueue', channelSendId: 'lead-1' },
  };
  // What the Claude reader makes of the user record the channel message becomes: the wrapper off, its send_id kept.
  const delivery = {
    id: 'u-1',
    at: '2026-11-08T09:00:00.700Z',
    role: 'user',
    text: SENT,
    data: { channelSendId: 'lead-1' },
  };
  const unrelated = { id: 'u-0', at: '2026-11-08T08:00:00.000Z', role: 'user', text: 'something earlier' };
  type Host = Awaited<ReturnType<typeof conversation>>['host'];
  const poll = async (host: Host, generation = GEN) =>
    await host.tool('channel_poll', { generation, waitMs: 0 }, { as: AS_F1 });
  const claim = async (host: Host, sendId: string, generation = GEN) =>
    await host.tool('channel_claim', { generation, sendId }, { as: AS_F1 });
  const rows = async (api: Awaited<ReturnType<typeof conversation>>['api'], sendId: string) =>
    (await api().sends(F1)).sends.filter(entry => entry.sendId === sendId);
  const row = async (api: Awaited<ReturnType<typeof conversation>>['api'], sendId: string) =>
    (await rows(api, sendId)).find(entry => entry.withdrawn !== true);

  /** Two sends on one lane: the first claimed at 0s and never received, the second claimed at 11s (its grant still live when the first expires at 12s). */
  const expiredFirstLiveSecond = async () => {
    const world = await conversation();
    const { host, ferrets, api, clock } = world;
    await poll(host);
    await api().send(F1, LEAD, { message: 'first', sendId: 'lead-1', label: 'blocker' });
    await poll(host);
    expect(await claim(host, 'lead-1')).toMatchObject({ data: { claimed: true } });
    ferrets.reviewEntries = [unrelated];
    await pass(clock, 11_000);
    await poll(host);
    await api().send(F1, LEAD, { message: 'second', sendId: 'lead-2', label: 'blocker' });
    await poll(host);
    expect(await claim(host, 'lead-2')).toMatchObject({
      data: { claimed: true, writeBudgetMs: CHANNEL_WRITE_BUDGET_MS },
    });
    return world;
  };

  test('REGRESSION: one expired claim preserves another live grant — the second send is not typed under its own live claim', async () => {
    const { host, ferrets, api, clock } = await expiredFirstLiveSecond();
    try {
      // The first expires at 12s (its tracker look lands a second later): the lane is broken and the first is typed; the
      // second's grant (11s) is still live, so it is neither typed nor read as never claimed.
      await pass(clock, 2_000);
      expect(ferrets.delivered.map(entry => entry.text)).toEqual([`${banner('message', 'blocker')}first`]);
      expect(await row(api, 'lead-2')).toMatchObject({ path: 'channel', fate: 'accepted' });
      // The second waits out its own grant + write budget + receipt window (11s + 2s + 10s), then is typed exactly once.
      await pass(clock, 9_000);
      expect(ferrets.delivered.map(entry => entry.text)).toEqual([`${banner('message', 'blocker')}first`]);
      await pass(clock, 1_000);
      expect(ferrets.delivered.map(entry => entry.text)).toEqual([
        `${banner('message', 'blocker')}first`,
        `${banner('message', 'blocker')}second`,
      ]);
      expect(await row(api, 'lead-2')).toMatchObject({ path: 'direct' });
    } finally {
      await host.stop();
    }
  });

  test('REGRESSION: the second send, still granted when the lane breaks, is delivered by its own receipt and never typed', async () => {
    const { host, ferrets, api, clock } = await expiredFirstLiveSecond();
    try {
      await pass(clock, 1_000);
      const entries = [
        unrelated,
        {
          ...receipt,
          id: 'queue-operation:2',
          at: '2026-11-08T09:00:12.500Z',
          text: `${banner('message', 'blocker')}second`,
          data: { ...receipt.data, channelSendId: 'lead-2' },
        },
        {
          ...delivery,
          id: 'u-2',
          at: '2026-11-08T09:00:12.700Z',
          text: `${banner('message', 'blocker')}second`,
          data: { channelSendId: 'lead-2' },
        },
      ];
      ferrets.reviewEntries = entries;
      // The look at the second send is its own deadline (11s + 2s + 10s): the receipt is read then, and it is delivered.
      await pass(clock, 12_000);
      expect(await row(api, 'lead-2')).toMatchObject({ path: 'channel', fate: 'delivered' });
      expect(ferrets.delivered.map(entry => entry.text)).toEqual([`${banner('message', 'blocker')}first`]);
    } finally {
      await host.stop();
    }
  });

  test('REGRESSION: both identical channel sends require and receive their own user proof', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-2', label: 'blocker' });
    await poll(host);
    await claim(host, 'lead-1');
    await claim(host, 'lead-2');
    ferrets.reviewEntries = [
      unrelated,
      receipt,
      delivery,
      { ...receipt, id: 'queue-operation:2', data: { ...receipt.data, channelSendId: 'lead-2' } },
      { ...delivery, id: 'u-2', data: { channelSendId: 'lead-2' } },
    ];
    await pass(clock, 2_000);
    try {
      expect(await row(api, 'lead-1')).toMatchObject({ fate: 'delivered', path: 'channel' });
      expect(await row(api, 'lead-2')).toMatchObject({ fate: 'delivered', path: 'channel' });
      expect(deliveredWithHold(ferrets)).toEqual([]);
    } finally {
      await host.stop();
    }
  });

  test('an agent send to a connected Claude ferret is handed to the channel, typed nowhere, then proven by the transcript', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);

    const sent = await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });

    // The answer names the channel (so the sender is never told something was typed), and so does a repeat of the same send.
    expect(sent).toMatchObject({
      ok: true,
      value: { disposition: 'sent', fate: 'accepted', sendId: 'lead-1', path: 'channel' },
    });
    expect(
      await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' }),
    ).toMatchObject({
      ok: true,
      value: { sendId: 'lead-1', path: 'channel' },
    });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(ferrets.queued).toEqual([]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', senderKind: 'agent', from: 'lead' });
    // The MCP server polls, is OFFERED the exact text that would have been typed (banner included), and claims it.
    const polled = await poll(host);
    expect(polled.data).toEqual({ messages: [{ sendId: 'lead-1', text: SENT, from: LEAD_NAME }] });
    expect(await claim(host, 'lead-1')).toMatchObject({ data: { claimed: true } });

    // Claude writes the enqueue line at once and the user entry when the turn takes it: delivered, never typed.
    ferrets.reviewEntries = [unrelated, receipt, delivery];
    await pass(clock, 6_000);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', fate: 'delivered' });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await host.stop();
  });

  test('a receipt alone (a busy ferret) makes it queued and it is still never typed', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await poll(host);
    await claim(host, 'lead-1');
    ferrets.reviewEntries = [unrelated, receipt];

    await pass(clock, 8_000);

    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', fate: 'queued', queueProof: 'transcript' });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    await host.stop();
  });

  test('a CLAIMED message with no receipt in the window marks the channel broken and is typed ONCE; nothing more is channelled', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await poll(host);
    // The server claimed (and wrote) it, but Claude refused the channel: no enqueue line ever appears.
    expect(await claim(host, 'lead-1')).toMatchObject({ data: { claimed: true } });
    ferrets.reviewEntries = [unrelated];

    await pass(clock, 12_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'direct', senderKind: 'agent', from: 'lead' });
    // No duplicate row, and no withdrawn one: the SAME row moved from the channel to typing.
    expect(await rows(api, 'lead-1')).toHaveLength(1);

    // The server is still polling (it does not know Claude dropped the channel): the broken channel routes nothing.
    await poll(host);
    await api().send(F1, LEAD, { message: 'second thing', sendId: 'lead-2', label: 'blocker' });
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT, `${banner('message', 'blocker')}second thing`]);
    expect(await row(api, 'lead-2')).toMatchObject({ path: 'direct' });
    expect((await poll(host)).data).toEqual({ messages: [] });
    await host.stop();
  });

  test('withdraw racing a delayed poll response: the late claim is refused, so exactly one transport carries the message', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    // The poll answer carrying it has LEFT the daemon, and is delayed on its way to the server.
    expect((await poll(host)).data).toEqual({ messages: [{ sendId: 'lead-1', text: SENT, from: LEAD_NAME }] });
    ferrets.reviewEntries = [unrelated];

    // No receipt and no claim in the window: the fallback types it.
    await pass(clock, 12_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);

    // The delayed answer finally reaches the server, which asks to push: refused, so nothing is written to Claude.
    expect(await claim(host, 'lead-1')).toMatchObject({ data: { claimed: false } });
    expect((await poll(host)).data).toEqual({ messages: [] });
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    await host.stop();
  });

  test('a claim from an older subscriber generation is refused once a newer server polled', async () => {
    const { host, api } = await conversation();
    await poll(host, 'old');
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await poll(host, 'old');

    // The server restarted: a new generation polls and is offered the unclaimed message again.
    expect((await poll(host, 'new')).data).toEqual({
      messages: [{ sendId: 'lead-1', text: SENT, from: LEAD_NAME }],
    });

    expect(await claim(host, 'lead-1', 'old')).toMatchObject({ data: { claimed: false } });
    expect(await claim(host, 'lead-1', 'new')).toMatchObject({ data: { claimed: true } });
    await host.stop();
  });

  test('a fall back that cannot type (the bind failed) leaves the row on the typing path, retried and typed once when it works', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    ferrets.reviewEntries = [unrelated];
    await pass(clock, 5_000);
    // From here every try to reach the pane fails, as a failed bind or a refusal in between would.
    ferrets.script.observe = () => Promise.reject(new Error('the pane could not be bound'));

    await pass(clock, 8_000);

    // Nothing was typed, nothing was lost, and the row was moved — not withdrawn and re-created.
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(await rows(api, 'lead-1')).toHaveLength(1);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'direct', fate: 'accepted', attempt: 1 });

    // The pane comes back: the tracker's next look types it, exactly once.
    ferrets.script.observe = undefined;
    await pass(clock, 3_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    await pass(clock, 10_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    expect(await rows(api, 'lead-1')).toHaveLength(1);
    await host.stop();
  });

  test('a claim granted late (past the receipt window of the send) is waited out: grant + write budget + window pass before anything is typed, then it is typed ONCE', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await poll(host);
    ferrets.reviewEntries = [unrelated];
    await pass(clock, 9_000);
    // The daemon grants the claim just before the send's own window ends; the answer may reach the server late.
    expect(await claim(host, 'lead-1')).toMatchObject({
      data: { claimed: true, writeBudgetMs: CHANNEL_WRITE_BUDGET_MS },
    });

    // Past the send's own window and past grant + window (19 s), a second short of grant + budget + window: nothing typed.
    await pass(clock, 11_000);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', fate: 'accepted' });

    await pass(clock, 2_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'direct' });
    await pass(clock, 10_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    // The server's late answer is the daemon's refusal: nothing more can be pushed.
    expect(await claim(host, 'lead-1')).toMatchObject({ data: { claimed: false } });
    await host.stop();
  });

  test('a claim granted in the instant between the last look and the typing keeps the row on the channel: nothing is typed inside the write budget', async () => {
    const { host, ferrets, api, clock, writes } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await poll(host);
    let racing = false;
    let granted: ReturnType<typeof claim> | undefined;
    Object.defineProperty(ferrets, 'reviewEntries', {
      configurable: true,
      get: () => {
        if (racing) {
          racing = false;
          // The next ledger read is the fall back's own: the server's claim lands there.
          writes.onLines = () => {
            writes.onLines = undefined;
            granted = claim(host, 'lead-1');
          };
        }
        return [unrelated];
      },
    });
    await pass(clock, 8_000);
    racing = true;

    await pass(clock, 4_000);
    expect(await granted).toMatchObject({ data: { claimed: true } });
    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', fate: 'accepted' });

    // Its own deadline is grant + budget + window: only then is it typed, once.
    await pass(clock, 14_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    expect(await rows(api, 'lead-1')).toHaveLength(1);
    await host.stop();
  });

  test('two IDENTICAL channel sends do not share one receipt: only lead-1 was enqueued, so lead-2 is typed once and lead-1 never', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-2', label: 'blocker' });
    await poll(host);
    await claim(host, 'lead-1');
    await claim(host, 'lead-2');
    // Claude's transcript shows ONE enqueue line, for lead-1 (its entry carries the wrapper's send id).
    ferrets.reviewEntries = [unrelated, receipt];

    await pass(clock, 14_000);

    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', fate: 'queued', queueProof: 'transcript' });
    expect(await row(api, 'lead-2')).toMatchObject({ path: 'direct' });
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    await host.stop();
  });

  test('a slow receipt that shows up just before the typing means nothing is typed', async () => {
    const { host, ferrets, api, clock } = await conversation();
    await poll(host);
    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });
    await poll(host);
    await claim(host, 'lead-1');
    ferrets.reviewEntries = [unrelated];
    await pass(clock, 8_000);
    // The enqueue line is written between the last look and the deadline's own.
    ferrets.reviewEntries = [unrelated, receipt];

    await pass(clock, 6_000);

    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'channel', fate: 'queued' });
    await host.stop();
  });

  test('the daemon’s own notice goes through the channel too, from Ferretry', async () => {
    const { host, ferrets, api, apiFor } = await conversation(
      new HarnessFerrets(),
      OPEN,
      {},
      { consumers: ['agenda'] },
    );
    await poll(host);

    // Agenda's turn-end check is the daemon speaking; it reaches the port as its own plugin.
    await apiFor('agenda').send(F1, { kind: 'agenda' }, { message: 'finish your turn', sendId: 'agenda-1' });

    expect(deliveredWithHold(ferrets)).toEqual([]);
    expect((await poll(host)).data).toEqual({
      messages: [{ sendId: 'agenda-1', text: 'finish your turn', from: 'Ferretry' }],
    });
    expect(await row(api, 'agenda-1')).toMatchObject({ path: 'channel', senderKind: 'daemon' });
    await host.stop();
  });

  test('the owner’s own message is typed, never channelled, even while the channel is connected', async () => {
    const { host, ferrets } = await conversation();
    await poll(host);

    await send(host, 'owner-1', 'f1', { message: 'from the owner' });

    expect(deliveredWithHold(ferrets)).toEqual([{ text: 'from the owner' }]);
    expect((await poll(host)).data).toEqual({ messages: [] });
    await host.stop();
  });

  test('the Warden speaks by typing, never through the channel', async () => {
    const { host, ferrets, api } = await conversation();
    await poll(host);

    await api().send(F1, { kind: 'warden' }, { message: 'press on', sendId: 'w-1' });

    expect(ferrets.delivered.map(entry => entry.text)).toEqual(['press on']);
    await host.stop();
  });

  test('a ferret that is not connected is typed to, as before', async () => {
    const { host, ferrets, api } = await conversation();

    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });

    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    expect(await row(api, 'lead-1')).toMatchObject({ path: 'direct' });
    await host.stop();
  });

  test('a Codex ferret is typed to even when something is polling its name', async () => {
    const ferrets = new HarnessFerrets();
    const { host, api } = await conversation(ferrets, OPEN, { harness: 'codex' });
    await poll(host);

    await api().send(F1, LEAD, { message: 'ship the report', sendId: 'lead-1', label: 'blocker' });

    expect(ferrets.delivered.map(entry => entry.text)).toEqual([SENT]);
    await host.stop();
  });

  test('the channel tools answer only a ferret, and refuse what they cannot read', async () => {
    const { host } = await conversation();

    expect(await host.tool('channel_poll', { generation: GEN, waitMs: 0 }, { as: owner() })).toMatchObject({
      isError: true,
    });
    expect(await host.tool('channel_claim', { generation: GEN, sendId: 'x' }, { as: owner() })).toMatchObject({
      isError: true,
    });
    expect(await host.tool('channel_poll', { generation: GEN, waitMs: 99_000 }, { as: AS_F1 })).toMatchObject({
      isError: true,
    });
    expect(await host.tool('channel_poll', { waitMs: 0 }, { as: AS_F1 })).toMatchObject({ isError: true });
    expect(await host.tool('channel_claim', { generation: GEN }, { as: AS_F1 })).toMatchObject({ isError: true });
    expect(await poll(host)).toMatchObject({ text: 'no messages' });
    expect(await claim(host, 'never-offered')).toMatchObject({ text: 'not claimed', data: { claimed: false } });
    await host.stop();
  });
});

/**
 * THE SAFE PANE (owner ruling 2026-11-15): nothing is typed into a pane that is compacting, parked on a dialog or consent
 * prompt, or (for a ferret's message) holding text in its composer. The send is kept and the tracker looks every second.
 */
describe('a send waits for a safe pane and is typed within a second of it clearing', () => {
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 40; index += 1) await turn();
  };
  const pass = async (clock: { advance(by: number): Promise<void> }, ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += 1_000) {
      await clock.advance(1_000);
      await settle();
    }
  };
  const idle = ok({ alive: true, dead: false, promptReady: true, activeWork: false });
  const cases = [
    [
      'compacting its context',
      ok({ alive: true, dead: false, promptReady: false, activeWork: true, compacting: true }),
      'compacting',
    ],
    [
      'parked on a dialog',
      ok({
        alive: true,
        dead: false,
        promptReady: false,
        activeWork: false,
        blockingPrompt: 'Do you want to proceed?',
      }),
      'dialog',
    ],
  ] as const;
  for (const [name, held, waitReason] of cases) {
    test(`the owner’s send is kept while the pane is ${name} and typed once it clears`, async () => {
      const { host, ferrets, api, clock } = await conversation();
      let pane: typeof idle | typeof held = held;
      ferrets.script.observe = async () => pane;

      const kept = await send(host, 'owner-1', 'f1', { message: 'hello again' });

      expect(kept.json()).toMatchObject({ fate: 'accepted', waitReason });
      await pass(clock, 3_000);
      expect(deliveredWithHold(ferrets)).toEqual([]);
      expect(ferrets.queued).toEqual([]);
      pane = idle;
      await pass(clock, 1_000);
      expect(ferrets.delivered.map(entry => entry.text)).toEqual(['hello again']);
      expect((await api().sends(F1)).sends.filter(entry => entry.withdrawn !== true)).toHaveLength(1);
      await host.stop();
    });
  }

  test('a ferret’s send is kept while text sits in the composer and typed within a second of it being empty', async () => {
    const { host, ferrets, api, clock } = await conversation();
    let pane: Awaited<ReturnType<NonNullable<typeof ferrets.script.observe>>> = ok({
      alive: true,
      dead: false,
      promptReady: true,
      activeWork: false,
      draft: 'half a thought',
    });
    ferrets.script.observe = async () => pane;

    const kept = await api().send(
      F1,
      { kind: 'ferret', ferret: CALLER },
      { message: 'ship the report', sendId: 'lead-1', label: 'blocker' },
    );

    expect(kept).toMatchObject({ ok: true, value: { fate: 'accepted', waitReason: 'draft' } });
    await pass(clock, 3_000);
    expect(deliveredWithHold(ferrets)).toEqual([]);
    pane = ok({ alive: true, dead: false, promptReady: true, activeWork: false });
    await pass(clock, 1_000);
    expect(ferrets.delivered.map(entry => entry.text)).toEqual([`${banner('message', 'blocker')}ship the report`]);
    await host.stop();
  });
});
