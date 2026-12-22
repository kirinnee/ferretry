/**
 * Asking ahead (W1-21): the refresher's LAST group, run after the agent logins and the tools in the same minute. A renewal that
 * needs a person (a Claude login, every tool today) is ONE Request in the owner's Requests, raised 30 minutes before the earliest
 * expiry it lists. Design: https://ferretry-secrets.pages.dev/refresher/ "Asked ahead", "Press OK".
 *
 * ## What it does each pass
 * 1. Reads the items that need a person: agent logins ({@link LoginHealth.needsYouSoon}) and tools ({@link ToolRenewals.askItems}).
 * 2. {@link planAsk}: the ones inside 30 minutes, in order (agent logins, tools, MCP servers); a lapsed one asks nothing
 *    (the Warden's, as today). Related sign-ins are not yet grouped by their root.
 * 3. Keeps each Claude login's own sign-in READY: the machine starts it (the harness's own flow, `startForLaunch`) and, when its
 *    prompt times out, reopens it silently. The owner opens Settings › Sign-ins, which picks the running flow up, and the code goes
 *    straight into it: no code, URL or answer ever passes through the Request or Asks (the Request carries names and times only).
 * 4. ONE Request for the whole list (`signin:renewals:machine`). When the list changes the old Request is ended and a new one made.
 *    The first notice is silent; one push is asked for ({@link ASK_BUZZ}) when an item has 10 minutes left, once per item on that Request.
 * 5. Nothing to ask: the Request ends (`resolved` if its sign-ins were renewed, `cleared` if one lapsed) and the flows it started
 *    that did not finish are cancelled.
 *
 * ## Declared GAPs
 * - A tool's sign-in is not started by the machine: the Registry names no command for it.
 * - What was buzzed is held in memory: a restart inside the last 10 minutes may ask for one more push (Asks' own cap of one push
 *   per cause per 10 minutes bounds it).
 * - Each login and tool asks on its own; related sign-ins are not yet grouped by their root (follow-up).
 */
import {
  type AsksApiV2,
  type AskRef,
  clipText,
  type EndReason,
  type RequestMeta,
  signInProblemKey,
} from '@ferretry/core-asks/contract/v2';
import type { Clock } from '@ferretry/kernel/contract';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import { ReminderOutcomeSchema } from '../../../contract/index.ts';
import type { ExpiringLogin, RenewalGroup } from './health.ts';
import { type AskItem, askWords, buzzKey, planAsk } from './ask-ahead-plan.ts';

/** The reminder sender is given this long to answer; a pass never waits longer for it. */
export const REMINDER_DEADLINE_MS = 10_000;
/** What a warning calls the reminder sender: never what it answered. */
const SENDER = 'agenda';

/** The one Request's problem key: one per machine, whatever the number of sign-ins it lists. */
export const ASK_AHEAD_PROBLEM = signInProblemKey('renewals', 'machine');

/** The members of Asks this group uses (a build without Requests has none and nothing is asked). */
export interface AskAheadAsks {
  /** Durable, unended Requests for our problem key, including rows from an earlier daemon. */
  pending(): Promise<readonly AskRef[]>;
  readonly raiseRequest: NonNullable<AsksApiV2['raiseRequest']>;
  readonly endRequest: NonNullable<AsksApiV2['endRequest']>;
  /** The one push at 10 minutes left: Asks answers whether it may go now (its own cap) and writes a held one on the Log. */
  readonly requestPush: NonNullable<AsksApiV2['requestPush']>;
}

/** Asks' Request members, or `undefined` while this build has none. */
export function askAheadAsks(api: AsksApiV2 | undefined): AskAheadAsks | undefined {
  if (
    api?.raiseRequest === undefined ||
    api.endRequest === undefined ||
    api.requestPush === undefined ||
    api.readAgenda === undefined
  )
    return undefined;
  return {
    pending: async () => {
      const refs: AskRef[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.find({
          type: ['agenda'],
          state: ['open', 'answered'],
          limit: 200,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const row of page.rows) {
          if (row.raiser !== 'logins') continue;
          const agenda = await api.readAgenda?.(row.id);
          if (agenda?.request?.problemKey === ASK_AHEAD_PROBLEM && agenda.request.ended === undefined)
            refs.push(row.id);
        }
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      return refs;
    },
    raiseRequest: (input, meta) => (api.raiseRequest as NonNullable<AsksApiV2['raiseRequest']>)(input, meta),
    endRequest: (ref, reason, meta) => (api.endRequest as NonNullable<AsksApiV2['endRequest']>)(ref, reason, meta),
    requestPush: ref => (api.requestPush as NonNullable<AsksApiV2['requestPush']>)(ref),
  };
}

/** What a harness sign-in flow is, as far as keeping it ready needs: its id and whether it ended. */
export interface FlowSeen {
  readonly flowId: string;
  readonly state: 'starting' | 'awaiting' | 'finishing' | 'complete' | 'failed';
  /** A running sign-in borrowed from its existing caller is never ours to cancel. */
  readonly resumed?: boolean;
}

/** The harness's own sign-in, started and watched by the machine: the existing flow of each harness, never a shared abstraction. */
export interface AskAheadFlows {
  /** Starts the login's own sign-in, or picks the running one up; `restart` ends the running one first. */
  start(loginId: string, restart: boolean): Promise<FlowSeen>;
  status(flowId: string): Promise<FlowSeen>;
  cancel(flowId: string): Promise<void>;
}

export interface AskAheadPorts {
  readonly daemonId: string;
  /**
   * The reminder sender's path (the slot Agenda fills); called only after Asks permits this Request's reminder. It may answer
   * anything, hang or throw: the group bounds it, reads the answer strictly and says what went wrong by name only.
   */
  readonly push: (ref: AskRef) => Promise<unknown>;
  readonly asks: () => AskAheadAsks | undefined;
  /** Agent logins that need a person, with their expiry. */
  readonly agent: () => Promise<readonly ExpiringLogin[]>;
  /** The name a person gave a login, when it has one. */
  readonly labelOf: (loginId: string) => Promise<string | undefined>;
  /** Tools that need a person (a cache read). */
  readonly tools: () => readonly AskItem[];
  readonly flows: () => AskAheadFlows | undefined;
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  /** Names only. */
  warn(message: string, fields?: Record<string, string | number>): void;
}

/** Pacific time for the owner: `3:05 PM`. */
const pacific = (ms: number): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(
    new Date(ms),
  );

const GROUP_WORDS = { agent: 'Sign in again', tool: 'Sign in again from its own page', mcp: 'Sign in again' } as const;

export class AskAhead implements RenewalGroup {
  readonly id = 'ask-ahead' as const;
  /** The one open Request this group made, and the list it says. */
  #open:
    | {
        readonly ref: AskRef;
        readonly signature: string;
        readonly items: readonly AskItem[];
        readonly buzzed: Set<string>;
      }
    | undefined;
  /** The sign-in flow kept ready for each Claude login. */
  readonly #flows = new Map<string, { readonly id: string; readonly owned: boolean }>();
  readonly #warned = new Set<string>();
  #sequence = 0;
  #reconciled = false;
  readonly #startedAt: number;

  constructor(private readonly ports: AskAheadPorts) {
    this.#startedAt = ports.clock.nowMs();
  }

  /** What is asked now, for tests and the surfaces: the Request's list. */
  get asked(): readonly AskItem[] {
    return this.#open?.items ?? [];
  }

  async pass(signal: AbortSignal): Promise<void> {
    const asks = this.ports.asks();
    if (asks === undefined || signal.aborted) return;
    const now = this.ports.clock.nowMs();
    const items = [...(await this.#agentItems()), ...this.ports.tools()];
    const plan = planAsk(items, now);
    if (!this.#reconciled) {
      try {
        for (const ref of await asks.pending())
          await asks.endRequest(ref, plan.items.length === 0 ? 'resolved' : 'cleared', this.#meta('reconcile', now));
        this.#reconciled = true;
      } catch {
        this.#warnOnce('reconcile', 'the sign-in Requests could not be reconciled; the next pass tries again');
        return;
      }
    }
    await this.#keepReady(plan.items);
    if (plan.items.length === 0) {
      await this.#end(asks, now);
      return;
    }
    if (this.#open?.signature !== plan.signature) await this.#replace(asks, plan, now);
    const open = this.#open;
    // A failed close leaves the old row alive; it must never receive a new list's reminder.
    if (open === undefined || open.signature !== plan.signature) return;
    const buzz = planAsk(plan.items, now, open.buzzed).buzz;
    if (buzz.length === 0) return;
    // Marked first: a push that is held back is written on the Log by Asks, and is not asked for again every minute.
    for (const item of buzz) open.buzzed.add(buzzKey(item));
    await asks
      .requestPush(open.ref)
      .then(async verdict => {
        if (verdict.push) await this.#remind(open.ref);
      })
      .catch(() => {
        this.#warnOnce('push', 'the Request’s push could not be asked for');
      });
  }

  /** One reminder, within its deadline; a late, wrong-shaped or thrown answer is named (never shown) and costs nothing else. */
  async #remind(ref: AskRef): Promise<void> {
    let cancel: () => void = () => undefined;
    const late = new Promise<'late'>(resolve => {
      cancel = this.ports.clock.after(milliseconds(REMINDER_DEADLINE_MS), () => resolve('late'));
    });
    const sending = (async () => await this.ports.push(ref))();
    // A sender that settles after its deadline must not become an unhandled rejection.
    sending.catch(() => undefined);
    try {
      const answer = await Promise.race([sending, late]);
      if (answer === 'late') {
        this.#warnOnce('push-late', 'the reminder sender did not answer in time', { source: SENDER });
        return;
      }
      // No sender in the slot answers nothing; anything else must be the yes or no it owes.
      if (answer !== undefined && !ReminderOutcomeSchema.safeParse(answer).success)
        this.#warnOnce('push-shape', 'the reminder sender answered something Logins does not accept', {
          source: SENDER,
        });
    } finally {
      cancel();
    }
  }

  async #agentItems(): Promise<readonly AskItem[]> {
    const logins = await this.ports.agent().catch(() => []);
    return await Promise.all(
      logins.map(
        async (login): Promise<AskItem> => ({
          group: 'agent',
          key: `agent:${login.id}`,
          loginId: login.id,
          label: (await this.ports.labelOf(login.id).catch(() => undefined)) ?? login.id,
          expiresAt: login.expiresAt,
        }),
      ),
    );
  }

  /** Makes the one Request say the plan: the old one (another list) ends first, so the owner never holds two. */
  async #replace(asks: AskAheadAsks, plan: ReturnType<typeof planAsk>, now: number): Promise<void> {
    if (this.#open !== undefined && !(await this.#endOpen(asks, 'cleared'))) return;
    const words = askWords(plan.items);
    const machine = encodeURIComponent(this.ports.daemonId);
    const lines = plan.items.map(item => {
      const action =
        item.loginId === undefined
          ? GROUP_WORDS[item.group]
          : `[Open this sign-in](/d/${machine}/settings/logins/logins#machines/${machine}/sign-ins/${encodeURIComponent(item.loginId)})`;
      return `- ${item.label}: ends about ${pacific(item.expiresAt)} Pacific. ${action}.`;
    });
    const context = [
      ...lines,
      '',
      'Open Settings › Sign-ins. A Claude sign-in is already started for you: sign in there and paste the code it asks for.',
    ].join('\n');
    try {
      const raised = await asks.raiseRequest(
        {
          title: clipText(words.title, 240),
          premise: clipText(words.premise, 2_048),
          context,
          round: {
            action: { type: 'got-it' },
            after: 'Once each sign-in is renewed this request closes by itself; nothing else changes.',
          },
          urgency: 3,
          request: {
            place: 'request',
            expiresAt: instantFromEpochMs(plan.expiresAt as number),
            default: 'park',
            problemKey: ASK_AHEAD_PROBLEM,
            cause: 'other',
            unlocks: 'Ferrets keep working past the lapse',
          },
        },
        this.#meta('raise', now),
      );
      this.#open = { ref: raised.id, signature: plan.signature, items: plan.items, buzzed: new Set() };
    } catch {
      this.#warnOnce('raise', 'the sign-in Request could not be raised; the next pass tries again');
    }
  }

  async #end(asks: AskAheadAsks, now: number): Promise<void> {
    const open = this.#open;
    if (open === undefined) return;
    await this.#endOpen(asks, open.items.some(item => item.expiresAt <= now) ? 'cleared' : 'resolved');
  }

  async #endOpen(asks: AskAheadAsks, reason: EndReason): Promise<boolean> {
    const open = this.#open;
    if (open === undefined) return true;
    try {
      await asks.endRequest(open.ref, reason, this.#meta('end', this.ports.clock.nowMs()));
      this.#open = undefined;
      return true;
    } catch {
      this.#warnOnce('end', 'the sign-in Request could not be ended; Asks ends it at its own expiry');
      return false;
    }
  }

  /** The Claude logins in the list each keep their own sign-in ready; the ones that left it have theirs cancelled. */
  async #keepReady(listed: readonly AskItem[]): Promise<void> {
    const flows = this.ports.flows();
    if (flows === undefined) return;
    const wanted = new Set(
      listed.flatMap(item => (item.group === 'agent' && item.loginId !== undefined ? [item.loginId] : [])),
    );
    for (const loginId of wanted) await this.#ready(flows, loginId);
    for (const [loginId, flow] of this.#flows) {
      if (wanted.has(loginId)) continue;
      this.#flows.delete(loginId);
      if (flow.owned) await flows.cancel(flow.id).catch(() => undefined);
    }
  }

  /** Starts the login's sign-in, or reopens it silently once its window closed: no new Request, no push. */
  async #ready(flows: AskAheadFlows, loginId: string): Promise<void> {
    const held = this.#flows.get(loginId);
    try {
      const seen = held === undefined ? undefined : await flows.status(held.id).catch(() => undefined);
      if (seen !== undefined && seen.state !== 'failed') return;
      const started = await flows.start(loginId, false);
      this.#flows.set(loginId, { id: started.flowId, owned: started.resumed !== true });
    } catch {
      this.#warnOnce(`flow:${loginId}`, 'a sign-in could not be started ahead', { login: loginId });
    }
  }

  #meta(act: string, now: number): RequestMeta {
    this.#sequence += 1;
    return { requestId: `ask-ahead:${act}:${String(this.#startedAt)}:${String(this.#sequence)}:${String(now)}` };
  }

  /** A failure is said once for its kind and login (a name, never a value), not every minute. */
  #warnOnce(key: string, message: string, fields?: Record<string, string | number>): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.ports.warn(message, fields);
  }
}
