/**
 * The AsksApi v2 conformance suite and a stub store that passes it (PLAN §9 W0b: "v2 types compile against a stub
 * store"). A1's sqlite store and the train's bridge run the SAME suite; a consumer's tests use the stub.
 */
import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { sha256Hex } from '../snapshot/sha256.ts';
import { agendaTexts, checkItemWords, checkNoticeWords } from './notice-words.ts';
import {
  actorOf,
  type AskVerb,
  type AnswerId,
  type AnswerInput,
  type AnswersScope,
  type AskAnswerV2,
  type ApplyingAnswer,
  type AskChild,
  type AskChildQuery,
  AskConflictError,
  type AskFindQuery,
  AskForbiddenError,
  type AskFull,
  type AskId,
  type AskMessage,
  AskNotFoundError,
  AskQueryError,
  type AskRef,
  AskRefusedError,
  type AskRow,
  type AskSourceV2,
  tookAnswer,
  type AskTab,
  type AskVersion,
  type AsksApiV2,
  clipAtWord,
  CLOSE_REASONS,
  type CloseInput,
  checkRaiseAuthority,
  digestOf,
  findRows,
  fitRow,
  harnessPromptFlag,
  requestFlag,
  toldFlag,
  InMemoryReceipts,
  isOwner,
  isOwnerOrLead,
  NOTICE_LINE_LENGTH,
  type NoticeInput,
  type AgendaRaise,
  AgendaRaiseSchema,
  type OneOffInput,
  OneOffSchema,
  type OneOffRef,
  oneOffHash,
  oneOffKey,
  type OwnerAction,
  OwnerActionSchema,
  type Page,
  type RaiseInput,
  RaiseInputSchema,
  type RaiseMeta,
  RaiseMetaSchema,
  type RequestMeta,
  RequestMetaSchema,
  requireOwner,
  requireDeviceForRight,
  requireVersionForRight,
  requireOwnerOrLead,
  requireOwnerOrRaiser,
  slicePage,
  type SnoozeInput,
  answerCursor,
  answersPage,
  askRefText,
  FIND_SINCE_WINDOW,
  WARDEN_RAISER,
  type AskLineage,
  type AskTarget,
} from '../v2/index.ts';

export { agendaTexts, checkItemWords, checkNoticeWords, itemWordFaults, noticeWordFaults } from './notice-words.ts';

/** The most open asks of one ferret, as the real store has it. */
const MOST_OPEN = 200;
const NOW = '2026-12-08T12:00:00.000Z';

/**
 * What a call that should fail threw (`undefined` when it finished): `expect(await failure(call)).toBeInstanceOf(X)`. Use this,
 * never `expect(call).rejects`: Bun 1.4.4 holds a worker reply back until its 2 s deadline when the first round trip happens
 * inside `.rejects`, so a test against the real store stalls and times out.
 */
export const failure = async (call: Promise<unknown> | undefined): Promise<unknown> =>
  await Promise.resolve(call).then(
    () => undefined,
    (error: unknown) => error,
  );

/** The same as {@link failure}, as a function that throws it (or does not), for `expect(await thrower(call)).toThrow(/x/)`. */
export const thrower = async (call: Promise<unknown> | undefined): Promise<() => void> => {
  const error = await failure(call);
  return () => {
    if (error !== undefined) throw error;
  };
};

/** What a wake-up said (the stub keeps the ones it would have published). */
export interface StubAnswered {
  readonly ask: string;
  readonly answerId: string;
  readonly raiser: string;
}

interface StubAsk {
  readonly full: AskFull;
  readonly raiser: string;
  readonly tabs: readonly AskTab[];
}

/**
 * ONE machine's asks, shared by every caller's view of it ({@link StubAsksV2Store.view}); in memory, lost on restart. The
 * authority rules, standing, answers, `apply` and the wake-ups are the contract's, written once here for consumers' tests.
 */
export class StubAsksV2Store {
  readonly asks = new Map<string, StubAsk>();
  readonly raiseKeys = new Map<string, AskId>();
  readonly receipts = new InMemoryReceipts<unknown>();
  /** The tail of each ask's queue of acts: one act at a time per ask, as the real store does. */
  readonly flights = new Map<string, Promise<unknown>>();
  readonly answers: AskAnswerV2[] = [];
  readonly answered: StubAnswered[] = [];
  readonly sources = new Map<string, AskSourceV2>();
  readonly tellers = new Set<string>(['vault', 'accounts', 'board', 'git-accounts']);
  readonly told = new Set<string>();
  /** Who started whom: sub-ferret → its lead. */
  readonly leads = new Map<string, string>();
  /** `true` only in a test about HIDING words: it raises what no part may say, to prove that a ferret never reads it. */
  anyWords = false;
  seq = 0;
  version = 0;
  clock = 0;
  sequence = 0;

  /** Time advances one second per write, so `at` orders asks the way a real clock would. */
  at(): Instant {
    this.clock += 1;
    return new Date(Date.parse(NOW) + this.clock * 1_000).toISOString() as Instant;
  }

  /** Lineage as Ferrets would say it (direct leads only; the stub has no chains). */
  readonly lineage: AskLineage = { isLeadOf: async (lead, ferret) => this.leads.get(ferret) === lead };

  view(caller = 'stub'): AsksApiV2 {
    return new StubAsksV2(this, caller);
  }
}

/** One caller's view of a {@link StubAsksV2Store}. `new StubAsksV2()` is a store of its own. */
export class StubAsksV2 implements AsksApiV2 {
  readonly tell?: (ferret: string, text: string, sendId: string) => Promise<'queued' | 'known'>;
  readonly #store: StubAsksV2Store;
  readonly #caller: string;

  constructor(store: StubAsksV2Store = new StubAsksV2Store(), caller = 'stub') {
    this.#store = store;
    this.#caller = caller;
    if (store.tellers.has(caller))
      this.tell = async (_ferret, _text, sendId) => {
        if (store.told.has(sendId)) return 'known';
        store.told.add(sendId);
        return 'queued';
      };
  }

  /** The ferret whose board holds the ask (its `from`), and whether only the owner answers it (a Warden escalation). */
  #target(ask: StubAsk): AskTarget {
    return { ferret: ask.full.from, ownerOnly: ask.raiser === WARDEN_RAISER };
  }

  #by(meta: { readonly by?: string | undefined }, verb: AskVerb): string {
    return actorOf(this.#caller, meta.by, verb);
  }

  async raise(input: RaiseInput, meta: RaiseMeta): Promise<AskRef> {
    const parsed = RaiseInputSchema.parse(input);
    const { requestId, raiseKey, mode } = RaiseMetaSchema.parse(meta);
    const by = this.#by(meta, 'raise');
    checkRaiseAuthority(parsed, by, this.#caller);
    // Every plugin's tests raise through this stub, so a notice the owner could not understand fails where it is written.
    if (parsed.raisedBy === 'daemon' && !this.#store.anyWords) checkNoticeWords(parsed);
    if (mode === 'standing' && parsed.kind !== 'notice' && parsed.kind !== 'task')
      throw new AskRefusedError('a standing ask is a notice or a task', 'invalid');
    const store = this.#store;
    const ref = await store.receipts.once(
      by,
      requestId,
      digestOf('raise', [parsed, raiseKey ?? null, mode ?? null]),
      async () => {
        const known = raiseKey === undefined ? undefined : store.raiseKeys.get(`${by}\u0000${raiseKey}`);
        if (known !== undefined) {
          const held = store.asks.get(known) as StubAsk;
          // Plain: the key names that ask for life, closed or not. Standing: open → replace in place; closed → a new ask.
          if (mode !== 'standing') return known;
          if (held.full.state === 'open') return this.#replace(held, parsed, known);
        }
        if (parsed.from !== undefined) {
          const held = [...store.asks.values()].filter(
            ask => ask.full.from === parsed.from && ask.full.state === 'open',
          ).length;
          if (held >= MOST_OPEN)
            throw new AskRefusedError(`that ferret already has the most open asks it may (${MOST_OPEN})`, 'full');
        }
        store.seq += 1;
        store.version += 1;
        const id = `A${store.seq}` as AskId;
        const tabs = (parsed.tabs ?? []).map(tab => ({ tab: tab.name, body: tab.body }));
        store.asks.set(id, {
          raiser: by,
          tabs,
          full: {
            id,
            ref: askRefText(id),
            type: parsed.kind,
            state: 'open',
            title: parsed.title,
            urgency: parsed.urgency,
            waiting: 'owner',
            about: parsed.about,
            ...(parsed.from === undefined ? {} : { from: parsed.from }),
            raisedBy: parsed.raisedBy,
            raiser: by,
            at: store.at(),
            summary: clipAtWord(parsed.why, NOTICE_LINE_LENGTH),
            why: parsed.why,
            ...(parsed.recommendation === undefined ? {} : { recommendation: parsed.recommendation }),
            ...(parsed.context === undefined ? {} : { context: parsed.context }),
            version: 1,
            ...(raiseKey === undefined ? {} : { raiseKey }),
          },
        });
        if (raiseKey !== undefined) store.raiseKeys.set(`${by}\u0000${raiseKey}`, id);
        return id;
      },
    );
    return ref as AskRef;
  }

  #replace(held: StubAsk, parsed: ReturnType<typeof RaiseInputSchema.parse>, id: AskId): AskId {
    const next: AskFull = {
      ...held.full,
      title: parsed.title,
      why: parsed.why,
      summary: clipAtWord(parsed.why, NOTICE_LINE_LENGTH),
      urgency: parsed.urgency,
      ...(parsed.context === undefined ? {} : { context: parsed.context }),
    };
    const same = JSON.stringify({ ...next, version: 0 }) === JSON.stringify({ ...held.full, version: 0 });
    if (!same) {
      this.#store.version += 1;
      this.#store.asks.set(id, { ...held, full: { ...next, version: held.full.version + 1 } });
    }
    return id;
  }

  notify(input: NoticeInput, meta: RaiseMeta): Promise<AskRef> {
    return this.raise({ ...input, kind: 'notice' }, meta);
  }

  async #change(
    ref: AskRef,
    verb: string,
    payload: unknown,
    meta: RequestMeta,
    authorize: (by: string, ask: StubAsk) => void | Promise<void>,
    patch: (ask: StubAsk, by: string) => Promise<Partial<AskFull> | undefined>,
  ): Promise<void> {
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = this.#by(meta, verb.startsWith('owner-') ? 'ownerAction' : (verb as AskVerb));
    const store = this.#store;
    await store.receipts.once(by, requestId, digestOf(verb, [ref, payload]), async () => {
      const run = async (): Promise<undefined> => {
        const ask = store.asks.get(ref);
        if (ask === undefined) throw new AskNotFoundError(ref);
        await authorize(by, ask);
        const changed = await patch(ask, by);
        if (changed === undefined) return undefined;
        store.version += 1;
        store.asks.set(ref, { ...ask, full: { ...ask.full, ...changed, version: ask.full.version + 1 } });
        return undefined;
      };
      const queued = store.flights.get(ref) ?? Promise.resolve();
      const turn = queued.then(run, run);
      const tail = turn.then(
        () => undefined,
        () => undefined,
      );
      store.flights.set(ref, tail);
      try {
        return await turn;
      } finally {
        if (store.flights.get(ref) === tail) store.flights.delete(ref);
      }
    });
  }

  async answer(ref: AskRef, answer: AnswerInput, meta: RequestMeta): Promise<void> {
    const store = this.#store;
    await this.#change(
      ref,
      'answer',
      answer,
      meta,
      (by, ask) => requireOwnerOrLead(by, this.#target(ask), store.lineage, 'answering'),
      async (ask, by) => {
        if (ask.full.state !== 'open') throw new AskRefusedError('that ask is closed', 'closed');
        if (answer.version !== undefined && answer.version !== ask.full.version)
          throw new AskRefusedError('the ask changed since you read it', 'ask_changed');
        const question = { raiser: ask.raiser, raiseKey: ask.full.raiseKey };
        requireDeviceForRight(by, question, answer);
        requireVersionForRight(question, answer);
        if (answer.effect === 'dismiss') {
          // The real store lists a dismissal among the owner's acts (its effect says so); `apply` is not run for it.
          store.sequence += 1;
          store.answers.push({
            answerId: `an_${sha256Hex(`${by}\u0000${meta.requestId}`).slice(0, 24)}` as AnswerId,
            ask: ref,
            by,
            answer,
            at: store.at(),
            sequence: store.sequence,
            ...(ask.full.raiseKey === undefined ? {} : { raiseKey: ask.full.raiseKey }),
          });
          return { state: 'dismissed', closedAt: store.at(), closeReason: 'dismissed' };
        }
        if (answer.effect === 'needs-info') return { waiting: 'ferret' };
        const answerId = `an_${sha256Hex(`${by}\u0000${meta.requestId}`).slice(0, 24)}` as AnswerId;
        const applying: ApplyingAnswer = {
          answerId,
          ask: ref,
          by,
          answer,
          at: store.at(),
          ...(ask.full.raiseKey === undefined ? {} : { raiseKey: ask.full.raiseKey }),
        };
        // The raiser's world moves first; a refusal leaves the ask open, and nothing below runs.
        const applied = await store.sources.get(ask.raiser)?.apply?.(applying);
        if (!tookAnswer(applied)) throw new AskRefusedError(applied.refused, 'source_refused');
        store.sequence += 1;
        store.answers.push({ ...applying, sequence: store.sequence });
        store.answered.push({ ask: ref, answerId, raiser: ask.raiser });
        return { state: 'answered', waiting: 'ferret', answer, answeredBy: by, closedAt: applying.at };
      },
    );
  }

  async close(ref: AskRef, input: CloseInput, meta: RequestMeta): Promise<void> {
    const store = this.#store;
    await this.#change(
      ref,
      'close',
      input,
      meta,
      async (by, ask) => {
        // A lead may also dismiss its sub-ferret's ask; any other reason is the owner's or the raiser's.
        if (input.reason === 'dismissed' && (await isOwnerOrLead(by, this.#target(ask), store.lineage))) return;
        requireOwnerOrRaiser(by, ask.raiser);
      },
      async ask =>
        ask.full.state === 'open' ? { state: 'dismissed', closedAt: store.at(), closeReason: input.reason } : undefined,
    );
  }

  async closeIfRevision(
    ref: AskRef,
    revision: number,
    input: CloseInput,
    meta: RequestMeta,
  ): Promise<{ readonly consumed: boolean }> {
    const store = this.#store;
    let consumed = false;
    await this.#change(
      ref,
      `close-if:${String(revision)}`,
      input,
      meta,
      async (by, ask) => {
        if (input.reason === 'dismissed' && (await isOwnerOrLead(by, this.#target(ask), store.lineage))) return;
        requireOwnerOrRaiser(by, ask.raiser);
      },
      async ask => {
        consumed = ask.full.state === 'open' && ask.full.version === revision;
        return consumed ? { state: 'dismissed', closedAt: store.at(), closeReason: input.reason } : undefined;
      },
    );
    return { consumed };
  }

  async snooze(ref: AskRef, input: SnoozeInput, meta: RequestMeta): Promise<void> {
    await this.#change(
      ref,
      'snooze',
      input,
      meta,
      (by, ask) => requireOwnerOrLead(by, this.#target(ask), this.#store.lineage, 'snoozing'),
      async ask => {
        if (ask.full.state !== 'open') return undefined;
        return input.until === null
          ? ({ waiting: 'owner', snoozedUntil: undefined } as unknown as Partial<AskFull>)
          : { waiting: 'snoozed', snoozedUntil: input.until };
      },
    );
  }

  async ownerAction(action: OwnerAction, meta: RequestMeta): Promise<AskFull> {
    const parsed = OwnerActionSchema.parse(action);
    const store = this.#store;
    const by = this.#by(meta, 'ownerAction');
    await this.#change(
      parsed.ask,
      `owner-${parsed.action}`,
      parsed,
      meta,
      (actor, ask) => {
        requireOwner(actor, 'an owner action');
        if (ask.full.about.kind !== 'machine')
          throw new AskForbiddenError('these actions belong to the machine agenda');
      },
      async ask => {
        if (ask.full.state !== 'open') return undefined;
        if (parsed.action === 'dismiss') {
          store.sequence += 1;
          store.answers.push({
            answerId: `an_${sha256Hex(`${by}\u0000${meta.requestId}`).slice(0, 24)}` as AnswerId,
            ask: parsed.ask,
            by,
            answer: { effect: 'dismiss' },
            at: store.at(),
            sequence: store.sequence,
          });
          return { state: 'dismissed', closedAt: store.at(), closeReason: 'dismissed' };
        }
        if (parsed.action === 'resolve') {
          store.sequence += 1;
          const answerId = `an_${sha256Hex(`${by}\u0000${meta.requestId}`).slice(0, 24)}` as AnswerId;
          store.answers.push({
            answerId,
            ask: parsed.ask,
            by,
            answer: { effect: 'done' },
            at: store.at(),
            sequence: store.sequence,
          });
          return { state: 'answered', waiting: 'ferret', answeredBy: by, closedAt: store.at() };
        }
        if (parsed.action === 'snooze') return { waiting: 'snoozed', snoozedUntil: parsed.until };
        return { waiting: 'owner', snoozedUntil: undefined } as unknown as Partial<AskFull>;
      },
    );
    return (await this.show(parsed.ask)) as AskFull;
  }

  registerSource(source: AskSourceV2): void {
    this.#store.sources.set(this.#caller, source);
  }

  async ownerAnswerBarrier(): Promise<number> {
    this.#store.sequence += 1;
    return this.#store.sequence;
  }

  async answers(scope: AnswersScope, after?: string): Promise<Page<AskAnswerV2>> {
    const store = this.#store;
    const mine = store.answers.filter(answer => {
      const ask = store.asks.get(answer.ask);
      if (ask === undefined || ask.raiser !== this.#caller) return false;
      if (scope.ask !== undefined && scope.ask !== answer.ask) return false;
      if (scope.raiseKey !== undefined && ask.full.raiseKey !== scope.raiseKey) return false;
      return scope.about === undefined || JSON.stringify(ask.full.about) === JSON.stringify(scope.about);
    });
    return answersPage(mine, after, { version: store.version, now: NOW });
  }

  async find(query: AskFindQuery): Promise<Page<AskRow>> {
    const store = this.#store;
    const key = query.key === undefined ? undefined : store.raiseKeys.get(`${this.#caller}\u0000${query.key}`);
    const own = `${this.#caller}\u0000`;
    const prefixed =
      query.keyPrefix === undefined
        ? undefined
        : new Set(
            [...store.raiseKeys]
              .filter(([name]) => name.startsWith(own) && name.slice(own.length).startsWith(query.keyPrefix as string))
              .map(([, id]) => id),
          );
    return findRows(
      [...store.asks.values()]
        .filter(({ full }) => query.key === undefined || full.id === key)
        .filter(({ full }) => prefixed === undefined || prefixed.has(full.id))
        .map(({ full }) => {
          const {
            id,
            ref,
            type,
            state,
            title,
            urgency,
            waiting,
            about,
            chat,
            from,
            raisedBy,
            raiser,
            at,
            summary,
            snoozedUntil,
          } = full;
          return fitRow({
            id,
            ref,
            type,
            state,
            title,
            urgency,
            waiting,
            ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
            about,
            ...(chat === undefined ? {} : { chat }),
            ...(from === undefined ? {} : { from }),
            raisedBy,
            ...(raiser === undefined ? {} : { raiser }),
            at,
            ...(summary === undefined ? {} : { summary }),
            ...harnessPromptFlag(full.raisedBy, full.raiseKey),
            ...requestFlag({ type, raisedBy, raiser: raiser ?? '', raiseKey: full.raiseKey ?? null }),
            ...(type === 'notice' && state === 'open' ? { version: full.version } : {}),
            ...toldFlag({ type, from, raisedBy, raiser: raiser ?? '', raiseKey: full.raiseKey ?? null }),
            ...(state === 'open' || full.answeredBy === undefined ? {} : { answeredBy: full.answeredBy }),
          });
        }),
      query,
      { version: store.version, now: NOW },
    );
  }

  async askedAgain(ref: AskRef): Promise<boolean> {
    const held = this.#store.asks.get(ref);
    if (held === undefined || held.raiser !== this.#caller) return false;
    if (held.full.state !== 'open' || held.full.waiting !== 'ferret') return false;
    this.#store.asks.set(ref, { ...held, full: { ...held.full, waiting: 'owner' } });
    return true;
  }

  async show(ref: AskRef): Promise<AskFull | undefined> {
    const full = this.#store.asks.get(ref)?.full;
    if (full === undefined) return undefined;
    const { type, from, raisedBy, raiser, raiseKey } = full;
    return { ...full, ...toldFlag({ type, from, raisedBy, raiser: raiser ?? '', raiseKey: raiseKey ?? null }) };
  }

  child(ref: AskRef, which: 'tabs', query?: AskChildQuery): Promise<Page<AskTab>>;
  child(ref: AskRef, which: 'messages', query?: AskChildQuery): Promise<Page<AskMessage>>;
  child(ref: AskRef, which: 'versions', query?: AskChildQuery): Promise<Page<AskVersion>>;
  async child(
    ref: AskRef,
    which: AskChild,
    query: AskChildQuery = {},
  ): Promise<Page<AskTab | AskMessage | AskVersion>> {
    const ask = this.#store.asks.get(ref);
    if (ask === undefined) throw new AskNotFoundError(ref);
    const rows: readonly (AskTab | AskMessage | AskVersion)[] = which === 'tabs' ? ask.tabs : [];
    return slicePage(rows, query, { entity: `ask.${which}`, version: this.#store.version, now: NOW });
  }
}

/** One raise input; `n` makes each distinct. */
export const sampleRaise = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'yesno',
  title: `Ship release ${n}?`,
  why: `Release ${n} is built and green.`,
  raisedBy: 'daemon',
  ...extra,
});

/**
 * What the suite needs from an implementation: ONE machine, seen by many callers. `fresh` gives a new empty machine each
 * test; `view(caller)` is that caller's AsksApiV2.
 */
export interface AsksV2Fixture {
  /** One caller's view of the machine (a plugin id, or a transport such as `agenda`). */
  view(caller: string): AsksApiV2;
  /** The input an implementation can raise (it may add `from`); defaults to {@link sampleRaise}. */
  readonly input?: (n: number, extra?: Partial<RaiseInput>) => RaiseInput;
  /** The input for an ask on the MACHINE's own agenda (no ferret); defaults to {@link sampleRaise}. */
  readonly machineInput?: (n: number, extra?: Partial<RaiseInput>) => RaiseInput;
  /** The ferret an agent raise may name as itself (the caller id of its view). Defaults to `s1`. */
  readonly ferret?: string;
  /** Who started whom: `lead` started `sub` (a ferret with its own board); `stranger` is related to neither. */
  readonly lineage: { readonly lead: string; readonly sub: string; readonly stranger: string };
  /** The wake-ups published so far. */
  published(): readonly StubAnswered[];
  /** Closes the store and opens it again over the same file (a daemon restart). A memory-only fixture leaves this out and the durability cases are skipped. */
  restart?(): Promise<void>;
}

const THE_OWNER = { by: 'host' } as const;

export function asksV2Conformance(name: string, fresh: () => AsksV2Fixture | Promise<AsksV2Fixture>): void {
  describe(`AsksApiV2 conformance: ${name}`, () => {
    const make = async () => {
      const fixture = await fresh();
      const input = fixture.input ?? sampleRaise;
      return {
        fixture,
        input,
        machineInput: fixture.machineInput ?? sampleRaise,
        ferret: fixture.ferret ?? 's1',
        // The caller most tests raise as, and the transport that carries the owner's acts.
        api: fixture.view('plugin-a'),
        other: fixture.view('plugin-b'),
        agenda: fixture.view('agenda'),
        lineage: fixture.lineage,
      };
    };

    test('a closed ask says why: the raisers reason, or dismissed for the owners own clear', async () => {
      const { api, agenda, input } = await make();
      const expired = await api.raise(input(1), { requestId: 'cr-1' });
      await api.close(expired, { reason: 'expired' }, { requestId: 'cr-c1' });
      expect((await api.show(expired))?.closeReason).toBe('expired');
      const cleared = await api.raise(input(2), { requestId: 'cr-2' });
      await agenda.close(cleared, { reason: 'dismissed' }, { requestId: 'cr-c2', ...THE_OWNER });
      expect((await api.show(cleared))?.closeReason).toBe('dismissed');
      const open = await api.raise(input(3), { requestId: 'cr-3' });
      expect((await api.show(open))?.closeReason).toBeUndefined();
    });

    // ─── raise: exactly once ───────────────────────────────────────────────────────────────────────────────────────

    test('the same requestId and payload twice is ONE ask', async () => {
      const { api, input } = await make();
      const first = await api.raise(input(1), { requestId: 'r1' });
      const second = await api.raise(input(1), { requestId: 'r1' });
      expect(second).toBe(first);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('concurrent raises with ONE requestId, through the API, make ONE ask', async () => {
      const { api, input } = await make();
      const [a, b, c] = await Promise.all([
        api.raise(input(1), { requestId: 'r1' }),
        api.raise(input(1), { requestId: 'r1' }),
        api.raise(input(1), { requestId: 'r1' }),
      ]);
      expect([b, c]).toEqual([a, a]);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('the same requestId with another payload is a conflict, and nothing is raised', async () => {
      const { api, input } = await make();
      await api.raise(input(1), { requestId: 'r1' });
      expect(await failure(api.raise(input(2), { requestId: 'r1' }))).toBeInstanceOf(AskConflictError);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('a request id belongs to its caller: another caller with the same id is another request', async () => {
      const { api, other, input } = await make();
      const mine = await api.raise(input(1), { requestId: 'r1' });
      const theirs = await other.raise(input(2), { requestId: 'r1' });
      expect(theirs).not.toBe(mine);
      expect((await api.find({})).rows).toHaveLength(2);
    });

    test('a raiseKey is ONE ask however many requests carry it', async () => {
      const { api, input } = await make();
      const first = await api.raise(input(1), { requestId: 'r1', raiseKey: 'loop:L3:ci:7' });
      const second = await api.raise(input(1), { requestId: 'r2', raiseKey: 'loop:L3:ci:7' });
      expect(second).toBe(first);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('concurrent raises with ONE raiseKey and different requestIds make ONE ask', async () => {
      const { api, input } = await make();
      const refs = await Promise.all(
        [1, 2, 3, 4].map(n => api.raise(input(1), { requestId: `r${n}`, raiseKey: 'gate:F9:review:3' })),
      );
      expect(new Set(refs).size).toBe(1);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('a bad input is refused by the schema before anything is written', async () => {
      const { api, input } = await make();
      expect(await thrower(api.raise({ ...input(1), kind: 'choice' }, { requestId: 'r1' }))).toThrow();
      expect(await thrower(api.raise({ ...input(1), urgency: 9 }, { requestId: 'r2' }))).toThrow();
      expect(await thrower(api.raise(input(1), { requestId: 'has space' }))).toThrow();
      expect((await api.find({})).rows).toHaveLength(0);
    });

    test('tabs ride the raise (at most 6, one-line names, unique) and are a child page', async () => {
      const { api, input } = await make();
      const tabs = [
        { name: 'Overview', body: 'what happened' },
        { name: 'Status', body: 'where it stands' },
        { name: 'Decisions', body: 'what is decided' },
      ];
      const ref = await api.raise(input(1, { tabs }), { requestId: 'r1' });
      const first = await api.child(ref, 'tabs', { limit: 2 });
      expect(first.rows.map(tab => tab.tab)).toEqual(['Overview', 'Status']);
      expect(first.next).not.toBeNull();
      const second = await api.child(ref, 'tabs', { limit: 2, cursor: first.next as string });
      expect(second.rows.map(tab => tab.tab)).toEqual(['Decisions']);
      expect(second.next).toBeNull();
      const seven = Array.from({ length: 7 }, (_, n) => ({ name: `Tab ${n}`, body: 'b' }));
      expect(await thrower(api.raise(input(2, { tabs: seven }), { requestId: 'r2' }))).toThrow();
      expect(
        await thrower(api.raise(input(3, { tabs: [tabs[0] as never, tabs[0] as never] }), { requestId: 'r3' })),
      ).toThrow();
      expect(
        await thrower(api.raise(input(4, { tabs: [{ name: 'a\nb', body: 'x' }] }), { requestId: 'r4' })),
      ).toThrow();
    });

    // ─── standing and the raise key ────────────────────────────────────────────────────────────────────────────

    const noticeOf = (input: (n: number) => RaiseInput, n: number): RaiseInput => ({
      ...input(1),
      kind: 'notice',
      title: `Cards nobody is working on (${n})`,
      why: `${n} cards have no ferret.`,
    });

    test('standing: the wording is replaced in place while the ask is open, and nothing is written when it is the same', async () => {
      const { api, input } = await make();
      const make1 = (n: number) => noticeOf(input, n);
      const meta = (requestId: string) => ({ requestId, raiseKey: 'warden:idle', mode: 'standing' as const });
      const first = await api.raise(make1(3), meta('r1'));
      const before = await api.show(first);
      expect(before?.version).toBe(1);
      expect(await api.raise(make1(3), meta('r2'))).toBe(first);
      expect((await api.show(first))?.version).toBe(1);
      expect(await api.raise(make1(5), meta('r3'))).toBe(first);
      const after = await api.show(first);
      expect(after?.title).toContain('(5)');
      expect(after?.version).toBe(2);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('standing: once the ask closed, a raise makes a NEW ask', async () => {
      const { api, input } = await make();
      const make1 = (n: number) => noticeOf(input, n);
      const meta = (requestId: string) => ({ requestId, raiseKey: 'warden:idle', mode: 'standing' as const });
      const first = await api.raise(make1(3), meta('r1'));
      await api.close(first, { reason: 'withdrawn' }, { requestId: 'c1' });
      const second = await api.raise(make1(3), meta('r2'));
      expect(second).not.toBe(first);
      expect((await api.show(second))?.state).toBe('open');
      expect((await api.find({ key: 'warden:idle' })).rows.map(row => row.id)).toEqual([second]);
    });

    test('a plain raiseKey after the ask closed returns the closed ask: no new ask, no new wording', async () => {
      const { api, input } = await make();
      const first = await api.raise(input(1), { requestId: 'r1', raiseKey: 'gate:F9:review:3' });
      await api.close(first, { reason: 'withdrawn' }, { requestId: 'c1' });
      const again = await api.raise(input(2), { requestId: 'r2', raiseKey: 'gate:F9:review:3' });
      expect(again).toBe(first);
      expect((await api.show(first))?.state).not.toBe('open');
      expect((await api.show(first))?.title).toBe(input(1).title);
      expect((await api.find({ state: ['open'] })).rows).toHaveLength(0);
    });

    test('standing is for a notice or a task, and needs its raiseKey', async () => {
      const { api, input } = await make();
      expect(await thrower(api.raise(input(1), { requestId: 'r1', raiseKey: 'k1', mode: 'standing' }))).toThrow();
      expect(await thrower(api.raise(noticeOf(input, 1), { requestId: 'r2', mode: 'standing' }))).toThrow();
    });

    test('find({ key }) returns the ask a raise key made, and nothing for a key nobody used', async () => {
      const { api, input } = await make();
      await api.raise(input(1), { requestId: 'r1' });
      const keyed = await api.raise(input(2), { requestId: 'r2', raiseKey: 'gate:F9:review:3' });
      expect((await api.find({ key: 'gate:F9:review:3' })).rows.map(row => row.id)).toEqual([keyed]);
      expect((await api.find({ key: 'gate:F9:review:4' })).rows).toHaveLength(0);
      expect((await api.show(keyed))?.raiseKey).toBe('gate:F9:review:3');
    });

    test('notify is a raise of a notice, once', async () => {
      const { api, input } = await make();
      const { kind: _kind, options: _options, fields: _fields, ...rest } = input(1) as RaiseInput;
      const first = await api.notify({ ...rest, title: 'Heads up' }, { requestId: 'n1' });
      expect(await api.notify({ ...rest, title: 'Heads up' }, { requestId: 'n1' })).toBe(first);
      expect((await api.show(first))?.type).toBe('notice');
    });

    // ─── authority (M2) ────────────────────────────────────────────────────────────────────────────────────────

    test('a plugin cannot act as the owner by passing `by`; a transport can', async () => {
      const { api, agenda, input } = await make();
      const ref = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      const acts = [
        () => api.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }),
        () => api.snooze(ref, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 's1', by: 'device:x' }),
        () => api.answer(ref, { effect: 'approve' }, { requestId: 'a2' }),
      ];
      for (const act of acts) expect(await failure(act())).toBeInstanceOf(AskForbiddenError);
      expect((await api.show(ref))?.state).toBe('open');
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a3', ...THE_OWNER });
      expect((await api.show(ref))?.state).toBe('answered');
    });

    test('close, whatever its reason, is the owner’s or the raiser’s', async () => {
      const { api, other, agenda, input } = await make();
      for (const reason of CLOSE_REASONS) {
        const ref = await api.raise(input(1, { title: `T ${reason}` }), { requestId: `r-${reason}` });
        expect(await failure(other.close(ref, { reason }, { requestId: `x-${reason}` }))).toBeInstanceOf(
          AskForbiddenError,
        );
        expect(await failure(other.close(ref, { reason }, { requestId: `y-${reason}`, by: 'host' }))).toBeInstanceOf(
          AskForbiddenError,
        );
        expect((await api.show(ref))?.state).toBe('open');
        await api.close(ref, { reason }, { requestId: `c-${reason}` });
        expect((await api.show(ref))?.state).not.toBe('open');
      }
      const mine = await api.raise(input(2), { requestId: 'r-own' });
      await agenda.close(mine, { reason: 'dismissed' }, { requestId: 'c-own', ...THE_OWNER });
      expect((await api.show(mine))?.state).toBe('dismissed');
    });

    test('a lead answers, snoozes and dismisses its sub-ferret’s ask; no other ferret does, and nobody answers its own', async () => {
      const { fixture, api, input, lineage, ferret } = await make();
      const { lead, sub, stranger } = lineage;
      const onSub = async (n: number) =>
        await api.raise(input(n, { kind: 'permission', from: sub }), { requestId: `r${n}` });
      const answered = await onSub(1);
      await fixture.view(lead).answer(answered, { effect: 'approve' }, { requestId: 'a1' });
      expect((await api.show(answered))?.state).toBe('answered');
      expect((await api.show(answered))?.answeredBy).toBe(lead);
      // The row of a list says it too, so a list of what is over names who answered; an open one has nobody to name.
      const listed = (await api.find({ state: ['answered'] })).rows.find(row => row.id === answered);
      expect(listed?.answeredBy).toBe(lead);
      expect((await api.answers({})).rows.map(row => row.by)).toEqual([lead]);
      const snoozed = await onSub(2);
      await fixture.view(lead).snooze(snoozed, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 's1' });
      expect((await api.show(snoozed))?.waiting).toBe('snoozed');
      const dismissed = await onSub(3);
      await fixture.view(lead).answer(dismissed, { effect: 'dismiss' }, { requestId: 'd1' });
      expect((await api.show(dismissed))?.state).toBe('dismissed');
      const closed = await onSub(4);
      await fixture.view(lead).close(closed, { reason: 'dismissed' }, { requestId: 'c1' });
      expect((await api.show(closed))?.state).toBe('dismissed');
      // Nobody else: an unrelated ferret, the sub-ferret itself, and the lead over ANOTHER ferret's ask (one it did not start).
      const open = await onSub(5);
      const elsewhere = await api.raise(input(6, { kind: 'permission', from: ferret }), { requestId: 'r6' });
      for (const [who, ref] of [
        [stranger, open],
        [sub, open],
        [lead, elsewhere],
      ] as const) {
        const view = fixture.view(who);
        expect(await failure(view.answer(ref, { effect: 'approve' }, { requestId: `x-a-${who}` }))).toBeInstanceOf(
          AskForbiddenError,
        );
        expect(
          await failure(view.snooze(ref, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: `x-s-${who}` })),
        ).toBeInstanceOf(AskForbiddenError);
        expect(await failure(view.answer(ref, { effect: 'dismiss' }, { requestId: `x-d-${who}` }))).toBeInstanceOf(
          AskForbiddenError,
        );
        expect(await failure(view.close(ref, { reason: 'dismissed' }, { requestId: `x-c-${who}` }))).toBeInstanceOf(
          AskForbiddenError,
        );
        expect((await api.show(ref))?.state).toBe('open');
      }
    });

    test('a lead cannot answer, snooze or dismiss a Warden escalation; the owner can', async () => {
      const { fixture, agenda, input, lineage } = await make();
      const warden = fixture.view('warden');
      const ref = await warden.raise(input(1, { kind: 'permission', from: lineage.sub }), { requestId: 'r1' });
      const lead = fixture.view(lineage.lead);
      expect(await failure(lead.answer(ref, { effect: 'approve' }, { requestId: 'a1' }))).toBeInstanceOf(
        AskForbiddenError,
      );
      expect(
        await failure(lead.snooze(ref, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 's1' })),
      ).toBeInstanceOf(AskForbiddenError);
      expect(await failure(lead.answer(ref, { effect: 'dismiss' }, { requestId: 'd1' }))).toBeInstanceOf(
        AskForbiddenError,
      );
      expect((await warden.show(ref))?.state).toBe('open');
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a2', ...THE_OWNER });
      expect((await warden.show(ref))?.state).toBe('answered');
    });

    test('an agent raise names the caller’s own ferret', async () => {
      const { fixture, input, ferret } = await make();
      const own = fixture.view(ferret);
      const asAgent = (from: string) => input(1, { raisedBy: 'agent', from });
      expect(await failure(own.raise(asAgent('someone-else'), { requestId: 'r1' }))).toBeInstanceOf(AskForbiddenError);
      expect(await failure(fixture.view('plugin-a').raise(asAgent(ferret), { requestId: 'r2' }))).toBeInstanceOf(
        AskForbiddenError,
      );
      const ref = await own.raise(asAgent(ferret), { requestId: 'r3' });
      expect((await own.show(ref))?.raisedBy).toBe('agent');
      expect((await own.find({})).rows).toHaveLength(1);
    });

    test('a ferret a transport carries may raise only as itself, never as the owner or in another ferret’s name', async () => {
      const { fixture, input, ferret } = await make();
      const agenda = fixture.view('agenda');
      const victim = 'victim-ferret';
      const asHuman = input(1, { raisedBy: 'human', from: victim });
      expect(await failure(agenda.raise(asHuman, { requestId: 'sp-1', by: ferret }))).toBeInstanceOf(AskForbiddenError);
      expect(
        await failure(agenda.raise(input(2, { raisedBy: 'daemon', from: victim }), { requestId: 'sp-2', by: ferret })),
      ).toBeInstanceOf(AskForbiddenError);
      expect(
        await failure(agenda.raise(input(3, { raisedBy: 'agent', from: victim }), { requestId: 'sp-3', by: ferret })),
      ).toBeInstanceOf(AskForbiddenError);
      expect((await fixture.view(victim).find({})).rows).toHaveLength(0);
      // Itself is fine; so is the owner's own raise through the same transport.
      const own = await agenda.raise(input(4, { raisedBy: 'agent', from: ferret }), { requestId: 'sp-4', by: ferret });
      expect((await agenda.show(own))?.raisedBy).toBe('agent');
      const owners = await agenda.raise(asHuman, { requestId: 'sp-5', ...THE_OWNER });
      expect((await agenda.show(owners))?.raisedBy).toBe('human');
    });

    test('an ask says who raised it: the caller’s id, or the ferret a transport carried', async () => {
      const { fixture, api, input, ferret } = await make();
      const plain = await api.raise(input(1), { requestId: 'rs-1' });
      expect((await api.show(plain))?.raiser).toBe('plugin-a');
      expect((await api.find({})).rows.find(row => row.id === plain)?.raiser).toBe('plugin-a');
      const own = await fixture
        .view(ferret)
        .raise(input(2, { raisedBy: 'agent', from: ferret }), { requestId: 'rs-2' });
      expect((await fixture.view(ferret).show(own))?.raiser).toBe(ferret);
      const carried = await fixture
        .view('agenda')
        .raise(input(3, { raisedBy: 'agent', from: ferret }), { requestId: 'rs-3', by: ferret });
      expect((await api.show(carried))?.raiser).toBe(ferret);
    });

    // ─── one act at a time per ask ─────────────────────────────────────────────────────────────────────────────

    test('two answers in flight at once: the raiser’s apply runs one at a time, only for the winner, and matches the feed', async () => {
      const { fixture, api, agenda, input, lineage } = await make();
      const applied: string[] = [];
      let running = 0;
      let overlapped = false;
      api.registerSource({
        apply: async answer => {
          running += 1;
          overlapped ||= running > 1;
          await Bun.sleep(40);
          applied.push(`${answer.by}:${answer.answer.effect}`);
          running -= 1;
          return 'applied';
        },
      });
      const ref = await api.raise(input(1, { kind: 'permission', from: lineage.sub }), { requestId: 'sf-1' });
      const lead = fixture.view(lineage.lead);
      const owner = failure(agenda.answer(ref, { effect: 'reject' }, { requestId: 'sf-o', ...THE_OWNER }));
      await Bun.sleep(5);
      const loser = failure(lead.answer(ref, { effect: 'approve' }, { requestId: 'sf-l' }));
      expect(await owner).toBeUndefined();
      expect(await loser).toBeInstanceOf(AskRefusedError);
      expect(overlapped).toBe(false);
      expect(applied).toEqual(['host:reject']);
      expect((await api.answers({})).rows.map(row => `${row.by}:${row.answer.effect}`)).toEqual(['host:reject']);
    });

    // ─── answer, snooze: exactly once ──────────────────────────────────────────────────────────────────────────

    test('an answer is applied once by its requestId: the version bumps once', async () => {
      const { api, agenda, input } = await make();
      const ref = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      const v0 = (await api.show(ref))?.version as number;
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER });
      const v1 = (await api.show(ref))?.version as number;
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER });
      expect((await api.show(ref))?.version).toBe(v1);
      expect(v1).toBe(v0 + 1);
      expect((await api.answers({})).rows).toHaveLength(1);
    });

    test('the same answer id with another payload is a conflict', async () => {
      const { api, agenda, input } = await make();
      const ref = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER });
      expect(await failure(agenda.answer(ref, { effect: 'reject' }, { requestId: 'a1', ...THE_OWNER }))).toBeInstanceOf(
        AskConflictError,
      );
      expect((await api.answers({})).rows).toHaveLength(1);
    });

    test('snooze and unsnooze are applied once; a snoozed ask is not `me`', async () => {
      const { api, agenda, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      const until = '2030-01-01T00:00:00.000Z' as never;
      await agenda.snooze(ref, { until }, { requestId: 's1', ...THE_OWNER });
      const v1 = (await api.show(ref))?.version;
      await agenda.snooze(ref, { until }, { requestId: 's1', ...THE_OWNER });
      expect((await api.show(ref))?.version).toBe(v1);
      expect((await api.find({ in: 'me' })).rows).toHaveLength(0);
      const [row] = (await api.find({})).rows;
      expect(row?.waiting).toBe('snoozed');
      expect(row?.snoozedUntil).toBe(until);
      await agenda.snooze(ref, { until: null }, { requestId: 's2', ...THE_OWNER });
      await agenda.snooze(ref, { until: null }, { requestId: 's2', ...THE_OWNER });
      expect((await api.show(ref))?.version).toBe((v1 as number) + 1);
      expect((await api.find({ in: 'me' })).rows.map(r => r.id)).toEqual([ref]);
      expect((await api.find({})).rows[0]?.snoozedUntil).toBeUndefined();
    });

    test('the request id is the caller’s: another owner with the same id is another request', async () => {
      const { api, agenda, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      const first = '2030-01-01T00:00:00.000Z' as never;
      const second = '2031-01-01T00:00:00.000Z' as never;
      await agenda.snooze(ref, { until: first }, { requestId: 's1', by: 'device:a' });
      await agenda.snooze(ref, { until: second }, { requestId: 's1', by: 'device:b' });
      expect((await api.show(ref))?.snoozedUntil).toBe(second);
    });

    test('a double close is applied once, whoever sends it', async () => {
      const { api, agenda, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      await agenda.close(ref, { reason: 'dismissed' }, { requestId: 'c1', ...THE_OWNER });
      const v1 = (await api.show(ref))?.version;
      await agenda.close(ref, { reason: 'dismissed' }, { requestId: 'c1', ...THE_OWNER });
      await agenda.close(ref, { reason: 'dismissed' }, { requestId: 'c2', ...THE_OWNER });
      expect((await api.show(ref))?.version).toBe(v1);
      expect((await api.find({})).rows).toHaveLength(0);
      expect((await api.find({ state: ['dismissed'] })).rows.map(row => row.id)).toEqual([ref]);
    });

    // ─── answers, apply, the wake-up ───────────────────────────────────────────────────────────────────────────

    test('answers are the raiser’s own: in sequence order, narrowed by key or about, applied once by answerId', async () => {
      const { fixture, api, other, agenda, input } = await make();
      const a = await api.raise(input(1, { kind: 'permission', about: { kind: 'task', ref: 'F9' } }), {
        requestId: 'r1',
        raiseKey: 'gate:F9:1',
      });
      const b = await api.raise(input(2, { kind: 'permission' }), { requestId: 'r2' });
      const c = await other.raise(input(3, { kind: 'permission' }), { requestId: 'r3' });
      await agenda.answer(b, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER });
      await agenda.answer(c, { effect: 'approve' }, { requestId: 'a2', ...THE_OWNER });
      await agenda.answer(a, { effect: 'reject', text: 'not now' }, { requestId: 'a3', by: 'device:phone' });
      const mine = await api.answers({});
      expect(mine.rows.map(row => row.ask)).toEqual([b, a]);
      expect(mine.rows.map(row => row.by)).toEqual(['host', 'device:phone']);
      const [first, second] = mine.rows as [AskAnswerV2, AskAnswerV2];
      expect(second.sequence).toBeGreaterThan(first.sequence);
      expect(second.answer).toMatchObject({ effect: 'reject', text: 'not now' });
      expect(new Set(mine.rows.map(row => row.answerId)).size).toBe(2);
      expect((await api.answers({ raiseKey: 'gate:F9:1' })).rows.map(row => row.ask)).toEqual([a]);
      expect((await api.answers({ about: { kind: 'task', ref: 'F9' } })).rows.map(row => row.ask)).toEqual([a]);
      expect((await api.answers({ ask: b })).rows.map(row => row.ask)).toEqual([b]);
      expect((await other.answers({})).rows.map(row => row.ask)).toEqual([c]);
      // after: a consumer keeps the cursor of the last answer it applied and reads only what came later.
      expect((await api.answers({}, answerCursor(first))).rows.map(row => row.ask)).toEqual([a]);
      expect((await api.answers({}, answerCursor(second))).rows).toHaveLength(0);
      // The wake-up carries the MACHINE id.
      expect(fixture.published().map(event => event.ask)).toEqual([b, c, a]);
      expect(fixture.published().every(event => /^A[1-9][0-9]*$/u.test(event.ask))).toBe(true);
    });

    test('answers page: limit and next walk every answer once', async () => {
      const { api, agenda, input } = await make();
      const refs: string[] = [];
      for (let n = 1; n <= 3; n += 1) {
        const ref = await api.raise(input(n, { kind: 'permission' }), { requestId: `r${n}` });
        refs.push(ref);
        await agenda.answer(ref, { effect: 'approve' }, { requestId: `a${n}`, ...THE_OWNER });
      }
      const seen: string[] = [];
      let after: string | undefined;
      for (let guard = 0; guard < 5; guard += 1) {
        const page = await api.answers({}, after);
        seen.push(...page.rows.map(row => row.ask));
        const last = page.rows.at(-1);
        if (last === undefined) break;
        after = answerCursor(last);
      }
      expect(seen).toEqual(refs);
    });

    test('answers LISTS every owner act with its effect, a dismissal included; `apply` never runs for it', async () => {
      const { api, agenda, input } = await make();
      let applied = 0;
      api.registerSource({
        apply: async () => {
          applied += 1;
          return 'applied';
        },
      });
      const a = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      const b = await api.raise(input(2, { kind: 'permission' }), { requestId: 'r2' });
      await agenda.answer(a, { effect: 'dismiss', text: 'answer in chat' }, { requestId: 'd1', ...THE_OWNER });
      await agenda.answer(b, { effect: 'reject', text: 'no' }, { requestId: 'd2', ...THE_OWNER });
      const rows = (await api.answers({})).rows;
      expect(rows.map(row => [row.ask, row.answer.effect])).toEqual([
        [a, 'dismiss'],
        [b, 'reject'],
      ]);
      expect((await api.show(a))?.state).toBe('dismissed');
      expect(applied).toBe(1);
    });

    test('the raiser’s `apply` runs BEFORE the ask is answered; a refusal leaves it open with the sentence', async () => {
      const { fixture, api, agenda, input } = await make();
      let refuse: string | undefined;
      const seenWhileApplying: (string | undefined)[] = [];
      const applied: { answerId: string; by: string }[] = [];
      api.registerSource({
        apply: async answer => {
          applied.push({ answerId: answer.answerId, by: answer.by });
          seenWhileApplying.push((await api.show(answer.ask))?.state);
          return refuse === undefined ? 'applied' : { refused: refuse };
        },
      });
      const ref = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      refuse = 'the card cannot move right now';
      expect(await thrower(agenda.answer(ref, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER }))).toThrow(
        /the card cannot move right now/u,
      );
      expect((await api.show(ref))?.state).toBe('open');
      expect((await api.answers({})).rows).toHaveLength(0);
      refuse = undefined;
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a2', ...THE_OWNER });
      expect(seenWhileApplying).toEqual(['open', 'open']);
      expect((await api.show(ref))?.state).toBe('answered');
      expect((await api.answers({})).rows).toHaveLength(1);
      // ONE answer id (PLAN §4: applied once by answerId): what `apply` saw is what `answers()` and the wake-up say.
      const [answer] = (await api.answers({})).rows;
      expect(applied.at(-1)).toEqual({ answerId: answer?.answerId as string, by: 'host' });
      expect(answer?.by).toBe('host');
      expect(fixture.published()[0]?.answerId).toBe(answer?.answerId);
    });

    test('ownerAnswerBarrier only ever grows, and is above every answer given so far', async () => {
      const { api, agenda, input } = await make();
      const first = await api.ownerAnswerBarrier();
      const ref = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      await agenda.answer(ref, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER });
      const [answer] = (await api.answers({})).rows;
      const second = await api.ownerAnswerBarrier();
      expect(second).toBeGreaterThan(first);
      expect(second).toBeGreaterThan(answer?.sequence as number);
    });

    test('an owner action is a transport’s, on the machine’s own asks, applied once', async () => {
      const { api, agenda, input, machineInput } = await make();
      const onMachine = await api.raise(machineInput(1, { from: undefined, about: { kind: 'machine' } }), {
        requestId: 'r1',
      });
      const onFerret = await api.raise(input(2, { about: { kind: 'ferret', ref: 's1' } }), { requestId: 'r2' });
      expect(
        await failure(api.ownerAction({ action: 'dismiss', ask: onMachine }, { requestId: 'o1', ...THE_OWNER })),
      ).toBeInstanceOf(AskForbiddenError);
      expect(
        await failure(agenda.ownerAction({ action: 'dismiss', ask: onFerret }, { requestId: 'o2', ...THE_OWNER })),
      ).toBeInstanceOf(AskForbiddenError);
      const until = '2030-01-01T00:00:00.000Z' as never;
      const snoozed = await agenda.ownerAction(
        { action: 'snooze', ask: onMachine, until },
        { requestId: 'o3', ...THE_OWNER },
      );
      expect(snoozed.waiting).toBe('snoozed');
      const woken = await agenda.ownerAction({ action: 'unsnooze', ask: onMachine }, { requestId: 'o4', ...THE_OWNER });
      expect(woken.waiting).toBe('owner');
      const done = await agenda.ownerAction({ action: 'dismiss', ask: onMachine }, { requestId: 'o5', ...THE_OWNER });
      const again = await agenda.ownerAction({ action: 'dismiss', ask: onMachine }, { requestId: 'o5', ...THE_OWNER });
      expect(done.state).toBe('dismissed');
      expect(again.version).toBe(done.version);
    });

    test('only the Vault’s and Accounts’ views can tell a ferret something', async () => {
      const { fixture } = await make();
      expect(fixture.view('plugin-a').tell).toBeUndefined();
      expect(fixture.view('agenda').tell).toBeUndefined();
      const vault = fixture.view('vault');
      expect(await vault.tell?.('s1', 'your request ended', 'send-1')).toBe('queued');
      expect(await vault.tell?.('s1', 'your request ended', 'send-1')).toBe('known');
    });

    // ─── find ──────────────────────────────────────────────────────────────────────────────────────────────────

    test('find returns at most `limit` rows and a cursor that walks every ask once, newest first', async () => {
      const { api, input } = await make();
      const ids: string[] = [];
      for (let n = 1; n <= 7; n += 1) ids.push(await api.raise(input(n), { requestId: `r${n}` }));
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await api.find({ limit: 3, ...(cursor === undefined ? {} : { cursor }) });
        expect(page.rows.length).toBeLessThanOrEqual(3);
        seen.push(...page.rows.map(row => row.id));
        cursor = page.next ?? undefined;
        pages += 1;
        // An ask raised between pages never duplicates or skips one already on the way.
        if (pages === 1) await api.raise(input(99), { requestId: 'late' });
      } while (cursor !== undefined);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual([...ids].reverse());
    });

    test('a cursor from another query is refused, and so is one used with another limit', async () => {
      const { api, input } = await make();
      for (let n = 1; n <= 4; n += 1) await api.raise(input(n), { requestId: `r${n}` });
      const page = await api.find({ limit: 2 });
      expect(page.next).not.toBeNull();
      expect(await failure(api.find({ limit: 2, type: ['yesno'], cursor: page.next as string }))).toBeInstanceOf(
        AskQueryError,
      );
      expect(await failure(api.find({ limit: 3, cursor: page.next as string }))).toBeInstanceOf(AskQueryError);
    });

    test('an unknown type, state or sort is a 400 that lists the valid values', async () => {
      const { api } = await make();
      expect(await thrower(api.find({ type: ['nope' as never] }))).toThrow(/types: .*yesno/u);
      expect(await thrower(api.find({ state: ['nope' as never] }))).toThrow(/states: open/u);
      expect(await thrower(api.find({ sort: 'nope' as never }))).toThrow(/sorts: /u);
      expect(await failure(api.find({ limit: 201 }))).toBeInstanceOf(AskQueryError);
    });

    test('a row is a summary of at most 512 bytes, with its ^A reference', async () => {
      const { fixture, input, ferret } = await make();
      // A ferret's own words may be this long; a notice of the daemon's never is (`checkNoticeWords`).
      const own = fixture.view(ferret);
      const long = { title: 'T'.repeat(240), why: 'W'.repeat(2_000), raisedBy: 'agent', from: ferret } as const;
      await own.raise(input(1, long), { requestId: 'r1' });
      const [row] = (await own.find({})).rows;
      expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThanOrEqual(512);
      expect(row?.ref).toBe(`^${row?.id}`);
    });

    test('`in=` scopes: me, ferret, task, loop and machine', async () => {
      const { api, agenda, input } = await make();
      const onTask = await api.raise(input(1, { kind: 'permission', about: { kind: 'task', ref: 'F12' } }), {
        requestId: 'r1',
      });
      const onLoop = await api.raise(input(2, { about: { kind: 'loop', ref: 'L3' } }), { requestId: 'r2' });
      const onFerret = await api.raise(input(3, { about: { kind: 'ferret', ref: 's1' } }), { requestId: 'r3' });
      const onBug = await api.raise(input(4, { about: { kind: 'task', ref: 'B12' } }), { requestId: 'r4' });
      const ids = async (scope: string) => (await api.find({ in: scope as never })).rows.map(row => row.id).sort();
      expect(await ids('task:F12')).toEqual([onTask]);
      // A bug, an infra task and a chore have ids of their own (`B12`, `I3`, `C9`): they are asks' subjects too.
      expect(await ids('task:B12')).toEqual([onBug]);
      expect(await ids('loop:L3')).toEqual([onLoop]);
      expect(await ids('ferret:s1')).toContain(onFerret);
      expect(await ids('machine')).toHaveLength(4);
      expect(await ids('me')).toHaveLength(4);
      await agenda.answer(onTask, { effect: 'approve' }, { requestId: 'a1', ...THE_OWNER });
      expect(await ids('me')).not.toContain(onTask);
      // Who answered is read back from the ask.
      expect((await api.show(onTask))?.answeredBy).toBe('host');
      expect((await api.show(onBug))?.answeredBy).toBeUndefined();
    });

    test('`in=machine-own` is the asks about the machine that no ferret raised', async () => {
      const { api, input, machineInput } = await make();
      const notice = await api.raise(machineInput(1, { from: undefined, about: { kind: 'machine' } }), {
        requestId: 'r1',
      });
      await api.raise(input(2, { about: { kind: 'ferret', ref: 's1' } }), { requestId: 'r2' });
      await api.raise(input(3, { about: { kind: 'machine' }, from: 's1' }), { requestId: 'r3' });
      expect((await api.find({ in: 'machine-own' })).rows.map(row => row.id)).toEqual([notice]);
    });

    test('`-urgency` ranks by urgency, then newest; the `state` filter picks closed asks', async () => {
      const { api, agenda, input } = await make();
      const low = await api.raise(input(1, { urgency: 0 }), { requestId: 'r1' });
      const high = await api.raise(input(2, { urgency: 3 }), { requestId: 'r2' });
      const mid = await api.raise(input(3, { urgency: 1 }), { requestId: 'r3' });
      const mid2 = await api.raise(input(4, { urgency: 1 }), { requestId: 'r4' });
      expect((await api.find({ sort: '-urgency' })).rows.map(row => row.id)).toEqual([high, mid2, mid, low]);
      await agenda.close(low, { reason: 'dismissed' }, { requestId: 'c1', ...THE_OWNER });
      expect((await api.find({ state: ['dismissed'] })).rows.map(row => row.id)).toEqual([low]);
      // Across states the ORDER is the store's: the real reader lists open first (`tests/unit/daemon/find/states.test.ts`); here only what is held.
      const both = await api.find({ state: ['open', 'dismissed'], sort: 'at' });
      expect(both.rows.map(row => row.id).sort()).toEqual([low, high, mid, mid2].sort());
    });

    test('search finds an ask by its ^A reference or its words', async () => {
      const { api, input } = await make();
      await api.raise(input(1, { title: 'Rotate the signing key' }), { requestId: 'r1' });
      const target = await api.raise(input(2, { title: 'Ship the release' }), { requestId: 'r2' });
      expect((await api.find({ search: `^${target}` })).rows.map(row => row.id)).toEqual([target]);
      expect((await api.find({ search: 'signing' })).rows).toHaveLength(1);
      expect((await api.find({ search: 'nothing-like-this' })).rows).toHaveLength(0);
    });

    test('a `since` the store cannot serve answers a reset page one', async () => {
      const { api, input } = await make();
      await api.raise(input(1), { requestId: 'r1' });
      const page = await api.find({ since: FIND_SINCE_WINDOW * 1_000_000 });
      expect(page.reset).toBe(true);
      expect(page.rows).toHaveLength(1);
    });

    test('show returns the full ask, and a missing one is undefined', async () => {
      const { api, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      expect(await api.show(ref)).toMatchObject({ id: ref, why: 'Release 1 is built and green.', state: 'open' });
      expect(await api.show('A9999' as AskRef)).toBeUndefined();
    });

    test('tabs, messages and versions are pages of their own, and paged', async () => {
      const { api, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      for (const which of ['tabs', 'messages', 'versions'] as const) {
        const page = await api.child(ref, which, { limit: 1 });
        expect(page.v).toBe(1);
        expect(page.next).toBeNull();
      }
      expect(await failure(api.child(ref, 'tabs', { cursor: 'not-a-cursor' }))).toBeInstanceOf(AskQueryError);
      expect(await failure(api.child('A9999' as AskRef, 'tabs'))).toBeInstanceOf(AskNotFoundError);
    });

    // ─── A1: authority per verb, keys per caller, the cap, durability ───────────────────────────────────────────────

    test('a transport is believed only for the verbs it carries: Tidy closes, and only closes', async () => {
      const { fixture, api, input } = await make();
      const tidy = fixture.view('tidy');
      const ref = await api.raise(input(1, { kind: 'permission' }), { requestId: 'r1' });
      expect(await failure(tidy.answer(ref, { effect: 'approve' }, { requestId: 't1', by: 'host' }))).toBeInstanceOf(
        AskForbiddenError,
      );
      expect(
        await failure(
          tidy.snooze(ref, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 't2', by: 'host' }),
        ),
      ).toBeInstanceOf(AskForbiddenError);
      expect(
        await failure(tidy.ownerAction({ action: 'dismiss', ask: ref }, { requestId: 't3', by: 'host' })),
      ).toBeInstanceOf(AskForbiddenError);
      expect((await api.show(ref))?.state).toBe('open');
      // On close its `by` is believed: the verified calling ferret (here: the owner's own clear).
      await tidy.close(ref, { reason: 'dismissed' }, { requestId: 't4', by: 'host' });
      expect((await api.show(ref))?.state).toBe('dismissed');
    });

    test('an owner action is the owner’s: a transport passing a non-owner is refused, a plugin passing the owner is not believed', async () => {
      const { api, agenda, input, machineInput } = await make();
      const ref = await api.raise(machineInput(1, { from: undefined, about: { kind: 'machine' } }), {
        requestId: 'r1',
      });
      expect(
        await failure(agenda.ownerAction({ action: 'dismiss', ask: ref }, { requestId: 'o1', by: 'some-ferret' })),
      ).toBeInstanceOf(AskForbiddenError);
      expect(await failure(agenda.ownerAction({ action: 'dismiss', ask: ref }, { requestId: 'o2' }))).toBeInstanceOf(
        AskForbiddenError,
      );
      void input;
      expect((await api.show(ref))?.state).toBe('open');
    });

    test('a raise key is the CALLER’s: two callers with one key make two asks', async () => {
      const { api, other, input } = await make();
      const mine = await api.raise(input(1), { requestId: 'r1', raiseKey: 'shared:key' });
      const theirs = await other.raise(input(2), { requestId: 'r2', raiseKey: 'shared:key' });
      expect(theirs).not.toBe(mine);
      expect((await api.find({ key: 'shared:key' })).rows.map(row => row.id)).toEqual([mine]);
      expect((await other.find({ key: 'shared:key' })).rows.map(row => row.id)).toEqual([theirs]);
    });

    test('a ferret holds only so many open asks; a closed one frees a slot', async () => {
      const { fixture, input, ferret } = await make();
      const own = fixture.view(ferret);
      const refs: AskRef[] = [];
      for (let n = 1; n <= MOST_OPEN; n += 1)
        refs.push(await own.raise(input(n, { raisedBy: 'agent', from: ferret }), { requestId: `c${n}` }));
      expect(
        await failure(own.raise(input(MOST_OPEN + 1, { raisedBy: 'agent', from: ferret }), { requestId: 'one-more' })),
      ).toBeInstanceOf(AskRefusedError);
      expect((await own.find({ limit: 200 })).rows).toHaveLength(MOST_OPEN);
      await own.close(refs[0] as AskRef, { reason: 'withdrawn' }, { requestId: 'c-close' });
      await own.raise(input(MOST_OPEN + 2, { raisedBy: 'agent', from: ferret }), { requestId: 'after-the-close' });
    });

    test('who answered and the raise key are stored WITH the answer: a restart changes neither', async () => {
      const { fixture } = await make();
      if (fixture.restart === undefined) return;
      const input = fixture.input ?? sampleRaise;
      const { lead, sub } = fixture.lineage;
      const api = () => fixture.view('plugin-a');
      const keyed = await api().raise(input(1, { kind: 'permission', from: sub }), {
        requestId: 'r1',
        raiseKey: 'gate:F9:1',
      });
      const plain = await api().raise(input(2, { kind: 'permission' }), { requestId: 'r2' });
      await fixture.view(lead).answer(keyed, { effect: 'approve' }, { requestId: 'a1' });
      await fixture.view('agenda').answer(plain, { effect: 'dismiss' }, { requestId: 'a2', by: 'device:phone' });
      await fixture.restart();
      const shown = await api().show(keyed);
      expect(shown?.answeredBy).toBe(lead);
      expect(isOwner(shown?.answeredBy as string)).toBe(false);
      expect(shown?.raiseKey).toBe('gate:F9:1');
      const feed = (await api().answers({})).rows;
      expect(feed.map(row => [row.ask, row.by, row.answer.effect, row.raiseKey])).toEqual([
        [keyed, lead, 'approve', 'gate:F9:1'],
        [plain, 'device:phone', 'dismiss', undefined],
      ]);
      expect((await api().find({ key: 'gate:F9:1', state: ['open', 'answered'] })).rows.map(row => row.id)).toEqual([
        keyed,
      ]);
      // The same answer retried after the restart is the same answer, not a second one.
      await fixture.view(lead).answer(keyed, { effect: 'approve' }, { requestId: 'a1' });
      expect((await api().answers({})).rows).toHaveLength(2);
      // A dismissal is never an answer: nobody is recorded as having answered it, on the item or in a list.
      expect((await api().show(plain))?.answeredBy).toBeUndefined();
      const over = (await api().find({ state: ['answered', 'dismissed'] })).rows;
      expect(over.map(row => [row.id, row.answeredBy]).sort()).toEqual(
        [
          [keyed, lead],
          [plain, undefined],
        ].sort(),
      );
    });
  });
}

/** Re-exported for a consumer's test: what a view's `by` means. */
/**
 * A view with the one-off port a build with topics has. The stub keeps no topics, so a one-off request is ONE ask (a task) under its
 * one-off key, made once per key, and it stands for both of its ids. Opt-in: a view without it behaves as a build with no topics.
 */
export const withOneOff = (view: AsksApiV2): AsksApiV2 =>
  new Proxy(view, {
    get: (target, name) => {
      if (name === 'oneOff')
        return async (input: OneOffInput): Promise<OneOffRef> => {
          const parsed = OneOffSchema.parse(input);
          const id = (await target.raise(
            {
              kind: 'task',
              title: parsed.title,
              why: parsed.premise,
              context: parsed.context,
              about: { kind: 'machine' },
              raisedBy: 'daemon',
              urgency: parsed.urgency,
            },
            { requestId: `oneoff:${oneOffHash(parsed.key)}`, raiseKey: oneOffKey(parsed.key) },
          )) as AskId;
          return { topic: id, agenda: id };
        };
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

export { actorOf, isOwner };

/**
 * A view with the agenda port a build with topics has. The stub keeps no topics, so an agenda is ONE `choice` ask under its raise key,
 * made once per key, whose options are the agenda's option IDS (so an owner's reply names an option by id, as a real agenda's does).
 * Opt-in: a view without it behaves as a build with no topics. Every agenda raised through it must be in the owner's words
 * ({@link checkItemWords}): nothing the program raises about a task names an id, a command or a path.
 */
export const withAgendas = (view: AsksApiV2): AsksApiV2 =>
  new Proxy(view, {
    get: (target, name) => {
      if (name === 'raiseAgenda')
        return async (input: AgendaRaise, meta: RaiseMeta): Promise<AskId> => {
          const { agenda } = AgendaRaiseSchema.parse(input);
          const action = agenda.rounds[0]?.action;
          const task = agenda.links.tasks[0];
          checkItemWords(agendaTexts(agenda));
          return (await target.raise(
            {
              // A plain Got it has no options, so it is a notice here: a choice without any is refused.
              kind: action?.type === 'got-it' ? 'notice' : 'choice',
              title: agenda.title,
              why: agenda.premise,
              context: agenda.context,
              about: task === undefined ? { kind: 'machine' } : { kind: 'task', ref: task },
              raisedBy: 'daemon',
              ...(action?.type === 'choice' ? { options: action.options.map(option => ({ label: option.id })) } : {}),
              ...(input.urgency === undefined ? {} : { urgency: input.urgency }),
            },
            meta,
          )) as AskId;
        };
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

export { itemFile } from './item-file.ts';
