/**
 * TRAIN-ONLY: deleted by A1; must never reach rebuild/5.0-after.
 *
 * AsksApi v2 (`contract/v2`) served from TODAY's engine, so the consumers (C1–C6, T1) can move to v2 on
 * `train/asks-v2` while v1 still stores the asks. A1 swaps the engine for one machine `asks.sqlite` and deletes this file
 * and every v1 type; the train-merge diff check fails if `v2-bridge` survives.
 *
 * What it maps, and what it does NOT promise (all G: a guess about what a consumer's test needs, until A1):
 * - **Ids.** Today's `A<n>` is per ferret's board; v2's is machine-wide. The bridge assigns a machine id the first time it
 *   sees `(ferret, v1 id)`: `A<boot · 10⁶ + n>`, where `boot` is the seconds since 2026-01-01 at this run's start (never
 *   the same for two runs, even two in one second) and `n` counts from 1. A machine id is valid for THIS RUN ONLY: after a
 *   restart a retried `^A…` from before it is NOT FOUND, never another ask. (It fits `AskIdSchema`: 15 digits, to about 2057.)
 * - **Exactly once.** A raise is keyed in the engine by `(source, entry)`, the entry being `<raiser>:rk-<hash of the raise
 *   key>` or `<raiser>:rq-<hash of caller + requestId>`, so a raise is idempotent across a restart too, and the engine entry
 *   is what says WHO raised an ask (so `answers`, `apply`, `close` authority and `find({ key })` read the engine, not
 *   memory). Answer, close, snooze and owner-action receipts and the payload digest check are in memory only (10,000 of
 *   them, 7 days, then forgotten): A1's `requests` table is durable.
 * - **Raise keys are per raiser** here (the raiser is part of the entry); A1's unique index is machine-wide. Keys name
 *   their owner (a loop, a task gate), so two raisers never share one.
 * - **Find.** Reads every board's snapshot, then filters, sorts and pages in memory (`findRows`): bounded in what it
 *   returns (≤ 200 rows, ≤ 256 KiB), honest about what it is (`since` always answers `reset`), not fast. A2 is the index.
 *   `Page.version` counts only the writes made THROUGH THIS BRIDGE (a v1 raise, an engine-side answer or a sweep does not
 *   bump it): it is not a change version.
 * - **Side fields** the engine has no column for (`urgency`, `about`, `recommendation`, `raiseKey`, `tabs`) are kept in
 *   memory (bounded) for asks raised through this bridge; any other ask reads `urgency` from its blocking flag and `about`
 *   from its board, and has no tabs of the ferret's own beyond the engine's.
 * - **Authority** is the contract's (`contract/v2/authority.ts`): `by` is believed from a transport plugin only; the owner,
 *   or a lead over its own sub-ferret's ask (lineage port; never a Warden escalation), answers, snoozes and dismisses; `close` is
 *   the owner's or the raiser's; an agent raise names its own ferret.
 * - **Messages and versions** are not served from today's engine until A1 (their pages are empty and `stale`).
 */
import { createHash } from 'node:crypto';
import {
  type AgendaItem,
  agendaState,
  type AgendaSnapshot,
  type ResolvedAgendaItem,
  MACHINE_AGENDA_ID,
} from '../../contract/index.ts';
import type { AskDraft, AsksApi, AskRef as V1Ref } from '../../contract/index.ts';
import {
  type AnswerId,
  type AnswerInput,
  AnswerInputSchema,
  type AskAbout,
  type CloseReason as V2CloseReason,
  type AskAnswerV2,
  AskForbiddenError,
  type AskFull,
  type AskId,
  AskIdSchema,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  type AskRow,
  type AsksApiV2,
  type AskChild,
  type AskKind,
  type AskMessage,
  type AskSourceV2,
  type AskTab,
  type AskVersion,
  actorOf,
  type AskLineage,
  type AskTarget,
  answersPage,
  type AnswersScope,
  AnswersScopeSchema,
  askRefText,
  BoundedMap,
  checkRaiseAuthority,
  type CloseInput,
  CloseInputSchema,
  digestOf,
  findRows,
  fitRow,
  InMemoryReceipts,
  isOwnerOrLead,
  type NoticeInput,
  type OwnerAction,
  OwnerActionSchema,
  type Page,
  RAISER_ID,
  type RaiseInput,
  RaiseInputSchema,
  RaiseMetaSchema,
  type RaiseTab,
  type RequestMeta,
  RequestMetaSchema,
  requireOwner,
  requireOwnerOrLead,
  requireOwnerOrRaiser,
  slicePage,
  type SnoozeInput,
  SnoozeInputSchema,
  TRANSPORT_PLUGINS,
  WARDEN_RAISER,
} from '../../contract/v2/index.ts';
import type { AgendaService } from '../lib/agenda/index.ts';
import { isWardenShaped } from '../lib/routes/ferret-reads.ts';
import { answersOn, closedAsOf, parseObligation } from './asks-port.ts';

/** What the bridge needs from today's engine: the v1 port and the agenda service's owner verbs. */
export interface V2BridgeDeps {
  readonly asks: Pick<AsksApi, 'raise' | 'standing' | 'snapshots' | 'close' | 'ownerDismiss' | 'ownerAction' | 'tell'>;
  readonly agenda: Pick<
    AgendaService,
    'answer' | 'answerAfter' | 'resolve' | 'needsInfo' | 'snooze' | 'unsnooze' | 'ownerAnswerBarrier'
  >;
  /** Who started whom (Ferrets): a lead may answer, snooze or dismiss its sub-ferret's ask. A stub in tests. */
  readonly lineage: AskLineage;
  /** The callers whose view has `tell` (v1's `TELLING_PLUGINS`: the Vault and Accounts). */
  readonly tellers: ReadonlySet<string>;
  /** Publishes the wake-up for an owner answer (`AskAnsweredV2`). */
  publish?(payload: { readonly ask: AskId; readonly answerId: AnswerId; readonly raiser: string }): void;
  /** Publishes `AsksChangedV2`. TRAIN-ONLY: A1 publishes it from asks.sqlite. */
  publishChanged?(payload: { readonly ask?: AskId }): void;
  now(): string;
  /** The daemon's clock in milliseconds (`kernel.clock.nowMs`): the boot an id belongs to, and the age of a remembered receipt. */
  nowMs(): number;
}

/** What `AskEvents` tells the bridge when the engine records an owner's answer. */
export interface V2Announcement {
  readonly ferret: string;
  readonly item: string;
  readonly answerId: string;
  readonly entry: string;
}

export interface V2Bridge {
  /** One plugin's (or route's) view. */
  (caller: string): AsksApiV2;
  /** Wakes the answered ask's raiser (the machine id is the bridge's). A no-op for an ask nobody raised through v2. */
  announce(announcement: V2Announcement): void;
  /** Republishes today's `asks.changed` as `AsksChangedV2`, naming the ask (the machine id is the bridge's). */
  changed(change: { readonly ferret: string; readonly item: string }): void;
}

interface Side {
  readonly urgency: number;
  readonly about: AskAbout;
  readonly recommendation?: string;
  readonly raiseKey?: string;
  readonly tabs?: readonly AskTab[];
  /** Who raised it: the engine's raiser is the daemon for every port raise, so an agent's is remembered here. */
  readonly raisedBy: RaiseInput['raisedBy'];
}

interface Entry {
  readonly id: AskId;
  readonly board: string;
  readonly v1: string;
  readonly item: AgendaItem | ResolvedAgendaItem;
  readonly row: AskRow;
  /** The engine entry this ask was raised under, or `undefined` for an ask raised outside the port. */
  readonly entry: string | undefined;
  /** Who raised it through v2 (a plugin id), the ferret that raised it, or `undefined`. */
  readonly raiser: string | undefined;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const HUMAN = { kind: 'human' } as const;
const SOURCE_PREFIXES = ['ask:', 'standing:'] as const;

/** The seconds since 2026-01-01 a run started at; never the same for two bridges in one process. */
const EPOCH_2026 = 1_767_225_600;
let lastBoot = 0;
const nextBoot = (nowMs: number): number => {
  lastBoot = Math.max(lastBoot + 1, Math.floor(nowMs / 1_000) - EPOCH_2026);
  return lastBoot;
};
const IDS_PER_BOOT = 1_000_000;

/** The raiser's prefix on an engine entry: its plugin id, else `X` (an owner, a device or a ferret: no hook, no answers). */
const prefixOf = (by: string): string => (RAISER_ID.test(by) ? by : 'X');

/** The entry (`<prefix>:rk-…` or `<prefix>:rq-…`) of any item the port raised, standing or not. */
function entryOfItem(sourceRef: string | null): string | undefined {
  const obligation = parseObligation(sourceRef);
  if (obligation !== undefined) return obligation.entry;
  const standing = SOURCE_PREFIXES.slice(1).find(prefix => sourceRef?.startsWith(prefix));
  if (standing === undefined || sourceRef === null) return undefined;
  const rest = sourceRef.slice(standing.length);
  return rest.slice(rest.indexOf(':') + 1);
}

/** `v2Bridge(deps)(caller)` is one plugin's (or route's) view; every view shares the one id map, receipts and keys. */
export function v2Bridge(deps: V2BridgeDeps): V2Bridge {
  const base = nextBoot(deps.nowMs()) * IDS_PER_BOOT;
  const memory = { now: () => deps.nowMs() };
  const byId = new Map<string, { board: string; v1: string }>();
  const byV1 = new Map<string, AskId>();
  const side = new BoundedMap<string, Side>(memory);
  // A raiser's `apply` hook, by caller id: registered at build, so a restart finds the same ones again.
  const sources = new Map<string, AskSourceV2>();
  const answerers = new BoundedMap<string, string>(memory);
  // How many v2 acts (answer, close, snooze, owner action, a standing rewording) changed an ask: the engine's own
  // `askVersion` moves only when its ferret edits, so the version v2 shows is that plus these.
  const bumps = new BoundedMap<string, number>(memory);
  const bump = (id: AskId): void => bumps.set(id, (bumps.get(id) ?? 0) + 1);
  const receipts = new InMemoryReceipts<unknown>(memory);
  let version = 0;
  let minted = 0;

  const idFor = (board: string, v1: string): AskId => {
    const key = `${board}~${v1}`;
    const known = byV1.get(key);
    if (known !== undefined) return known;
    if (minted >= IDS_PER_BOOT - 1)
      throw new AskRefusedError('this run of the train bridge has minted all its ask ids; restart the daemon', 'full');
    minted += 1;
    const id = AskIdSchema.parse(`A${base + minted}`);
    byV1.set(key, id);
    byId.set(id, { board, v1 });
    return id;
  };

  const locate = (ref: AskRef): { board: string; v1: string } => {
    const found = byId.get(ref);
    if (found === undefined) throw new AskNotFoundError(ref);
    return found;
  };

  const entryOf = (board: string, item: AgendaItem | ResolvedAgendaItem): Entry => {
    const id = idFor(board, item.id);
    const extra = side.get(id);
    const closed = 'resolvedAt' in item;
    const state = closed
      ? item.disposition === 'dismissed' || item.resolvedBy === 'daemon'
        ? ('dismissed' as const)
        : ('answered' as const)
      : ('open' as const);
    const view = agendaState(item);
    const blocking = !closed && (item.ping === true || item.blockingNow === true);
    const snoozedUntil = !closed && item.parked?.reason === 'snoozed' ? item.parked.until : undefined;
    const entry = entryOfItem(item.sourceRef);
    const prefix = entry === undefined ? undefined : entry.slice(0, Math.max(0, entry.indexOf(':')));
    const raiser =
      prefix !== undefined && RAISER_ID.test(prefix)
        ? prefix
        : item.raisedBy === 'agent' && item.raisedBySession !== null
          ? item.raisedBySession
          : undefined;
    const row = fitRow({
      id,
      ref: askRefText(id),
      type: item.kind === undefined ? 'task' : item.kind === 'info' ? 'notice' : (item.kind as AskKind),
      state,
      title: item.subject,
      urgency: extra?.urgency ?? (blocking ? 2 : 1),
      waiting: view.state === 'snoozed' ? 'snoozed' : view.state === 'resting' ? 'ferret' : 'owner',
      ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
      about: extra?.about ?? (board === MACHINE_AGENDA_ID ? { kind: 'machine' } : { kind: 'ferret', ref: board }),
      ...(board === MACHINE_AGENDA_ID ? {} : { from: board }),
      raisedBy: extra?.raisedBy ?? item.raisedBy,
      at: closed ? item.resolvedAt : item.waitingSince,
      summary: item.why.slice(0, 160),
    });
    return { id, board, v1: item.id, item, row, entry, raiser };
  };

  /** Every ask on every board, in a stable order. The honest cost of serving v2 from today's engine. */
  const readAll = async (): Promise<Entry[]> => {
    const snapshots: readonly AgendaSnapshot[] = await deps.asks.snapshots();
    const out: Entry[] = [];
    for (const board of [...snapshots].sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))) {
      const items = [...board.items, ...board.resolved].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
      for (const item of items) out.push(entryOf(board.sessionId, item));
    }
    return out;
  };

  const readOne = async (ref: AskRef): Promise<Entry> => {
    const { board, v1 } = locate(ref);
    const [snapshot] = await deps.asks.snapshots({ ferret: board });
    const item = [...(snapshot?.items ?? []), ...(snapshot?.resolved ?? [])].find(each => each.id === v1);
    if (item === undefined) throw new AskNotFoundError(ref);
    return entryOf(board, item);
  };

  const mutate = async <T>(
    caller: string,
    verb: string,
    payload: unknown,
    meta: RequestMeta,
    act: (by: string) => Promise<T>,
  ): Promise<T> => {
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by);
    return (await receipts.once(by, requestId, digestOf(verb, payload), async () => {
      const done = await act(by);
      version += 1;
      return done;
    })) as T;
  };

  const refuse = (result: {
    readonly ok: boolean;
    readonly error?: { readonly code: string; readonly message: string };
  }) => {
    if (!result.ok) throw new AskRefusedError(result.error?.message ?? 'refused', result.error?.code);
  };

  /** The answer, given once; the raiser's `apply` (when it has one) runs first and a refusal leaves the ask open. */
  const answerOn = async (
    entry: Entry,
    answer: AnswerInput,
    receipt: string,
    apply: AskSourceV2['apply'] | undefined,
    by: string,
  ): Promise<void> => {
    const { board, v1 } = entry;
    const note = answer.text ?? null;
    const before =
      apply === undefined
        ? undefined
        : async () => {
            const applied = await apply({
              answerId: `an_${receipt.slice(0, 24)}` as AnswerId,
              ask: entry.id,
              by,
              answer,
              at: deps.now() as AskAnswerV2['at'],
              ...(side.get(entry.id)?.raiseKey === undefined
                ? {}
                : { raiseKey: side.get(entry.id)?.raiseKey as string }),
            });
            if (applied !== 'applied') throw new AskRefusedError(applied.refused, 'source_refused');
          };
    const respond = async (response: Parameters<AgendaService['answer']>[2] | undefined) =>
      before === undefined
        ? response === undefined
          ? await deps.agenda.resolve(board, v1 as never, HUMAN, note, 'board', answer.version)
          : await deps.agenda.answer(board, v1 as never, response, HUMAN, note, 'board', receipt, answer.version)
        : await deps.agenda.answerAfter(
            board,
            v1 as never,
            response,
            HUMAN,
            note ?? undefined,
            receipt,
            answer.version,
            before,
          );
    answerers.set(`an_${receipt.slice(0, 24)}`, by);
    switch (answer.effect) {
      case 'approve':
      case 'reject':
        return refuse(await respond({ kind: 'permission', decision: answer.effect }));
      case 'choose':
        if (answer.choice === undefined) throw new AskRefusedError('choose names the choice', 'invalid');
        return refuse(await respond({ kind: 'multiple-choice', choice: answer.choice }));
      case 'good':
        return refuse(await respond({ kind: 'answer-review', verdict: 'good' }));
      case 'clarify':
        if (answer.values !== undefined)
          return refuse(
            await respond({
              kind: 'form',
              answers: Object.entries(answer.values).map(([id, picked]) => ({ id, picked })),
            }),
          );
        if (answer.text === undefined) throw new AskRefusedError('clarify says what to clarify', 'invalid');
        return refuse(await respond({ kind: 'answer-review', verdict: 'clarify', clarification: answer.text }));
      case 'done':
        return refuse(await respond(undefined));
      case 'needs-info':
        return refuse(await deps.agenda.needsInfo(board, v1 as never, HUMAN, note));
      case 'dismiss':
        return await deps.asks.ownerDismiss({ ferret: board, id: v1 as never } as V1Ref, answer.text);
    }
  };

  /** What an answer, snooze or dismissal is aimed at: the ferret's board, and whether only the owner may (a Warden escalation, or a daemon raise of a shape nobody lists: fail closed). */
  const targetOf = (entry: Entry): AskTarget => ({
    ferret: entry.board === MACHINE_AGENDA_ID ? undefined : entry.board,
    ownerOnly: isWardenShaped(entry.item) && (entry.raiser === undefined || entry.raiser === WARDEN_RAISER),
  });

  /** v2 has no "answered" close reason (a closure the system called answered is still a dismissal); the owner's own clear is `dismissed`. */
  const closeReasonOf = (item: ResolvedAgendaItem): V2CloseReason => {
    const reason = closedAsOf(item);
    return reason === undefined || reason === 'answered' ? 'dismissed' : reason;
  };

  /** Who gave the answer an answered ask carries: the one the bridge saw, else UNKNOWN (undefined, never the host: a consumer reads unknown as not the owner). */
  const answeredBy = (entry: Entry): string | undefined => {
    const last = answersOn(entry.board, entry.item).at(-1);
    return last === undefined ? undefined : answerers.get(last.id);
  };

  const full = (entry: Entry): AskFull => {
    const { item, row, id } = entry;
    const closed = 'resolvedAt' in item;
    const extra = side.get(id);
    const by = answeredBy(entry);
    return {
      ...row,
      why: item.why,
      ...(extra?.recommendation === undefined ? {} : { recommendation: extra.recommendation }),
      howToResolve: item.howToResolve,
      ...(item.context === undefined || item.context === null ? {} : { context: item.context }),
      ...(!closed && item.parked?.reason === 'snoozed' ? { snoozedUntil: item.parked.until } : {}),
      ...(closed ? { closedAt: item.resolvedAt } : {}),
      ...(closed && row.state === 'dismissed' ? { closeReason: closeReasonOf(item) } : {}),
      ...(extra?.raiseKey === undefined ? {} : { raiseKey: extra.raiseKey }),
      ...(by === undefined || row.state !== 'answered' ? {} : { answeredBy: by }),
      version: (item.askVersion ?? 1) + (bumps.get(id) ?? 0),
    };
  };

  const tabsOf = (entry: Entry): AskTab[] => [
    ...(entry.item.tabs ?? []).map(tab => ({ tab: tab.name, body: tab.body })),
    ...(side.get(entry.id)?.tabs ?? []),
  ];

  const keyEntry = (caller: string, key: string): string => `${prefixOf(caller)}:rk-${sha(key).slice(0, 40)}`;

  const view = (caller: string): AsksApiV2 => {
    const raise: AsksApiV2['raise'] = async (input: RaiseInput, meta) => {
      const parsed = RaiseInputSchema.parse(input);
      const { requestId, raiseKey, mode } = RaiseMetaSchema.parse(meta);
      const by = actorOf(caller, meta.by);
      checkRaiseAuthority(parsed, by);
      if (mode === 'standing' && parsed.kind !== 'notice' && parsed.kind !== 'task')
        throw new AskRefusedError('a standing ask is a notice or a task', 'invalid');
      const made = await receipts.once(
        by,
        requestId,
        digestOf('raise', [by, parsed, raiseKey ?? null, mode ?? null]),
        async () => {
          const board = parsed.from ?? (parsed.about.kind === 'ferret' ? parsed.about.ref : MACHINE_AGENDA_ID);
          const prefix = prefixOf(by);
          const entry =
            raiseKey === undefined
              ? `${prefix}:rq-${sha(`${by}\u0000${requestId}`).slice(0, 40)}`
              : keyEntry(by, raiseKey);
          const context =
            parsed.context === undefined && parsed.recommendation === undefined
              ? undefined
              : [
                  parsed.recommendation === undefined ? '' : `Recommendation: ${parsed.recommendation}`,
                  parsed.context ?? '',
                ]
                  .filter(Boolean)
                  .join('\n\n');
          const common = {
            source: parsed.raisedBy === 'agent' ? 'ferret' : 'daemon',
            entry,
            ref: {},
            subject: parsed.title,
            why: parsed.why,
            ...(parsed.howToResolve === undefined ? {} : { howToResolve: parsed.howToResolve }),
            ...(context === undefined ? {} : { context }),
            raisedBy:
              parsed.raisedBy === 'agent' && parsed.from !== undefined
                ? { kind: 'ferret' as const, ferret: parsed.from }
                : parsed.raisedBy === 'human'
                  ? { kind: 'owner' as const }
                  : { kind: 'daemon' as const },
            ferret: board,
            ...(parsed.urgency >= 2 ? { blocking: true } : {}),
          };
          // A standing raise that rewords an open ask is a change of it: the version moves once, and not when the words are the same.
          const prior =
            mode === 'standing'
              ? (await readAll()).find(each => each.entry === entry && each.row.state === 'open')
              : undefined;
          const ref =
            mode === 'standing'
              ? await deps.asks.standing({ ...common, ...(parsed.kind === 'task' ? { kind: 'task' as const } : {}) })
              : await deps.asks.raise({
                  ...common,
                  kind: parsed.kind,
                  ...(parsed.options === undefined ? {} : { options: parsed.options }),
                  ...(parsed.fields === undefined ? {} : { fields: parsed.fields }),
                } as AskDraft);
          const id = idFor(ref.ferret, ref.id);
          if (prior !== undefined && prior.id === id) {
            const now = (await readOne(id)).item;
            if (now.subject !== prior.item.subject || now.why !== prior.item.why || now.context !== prior.item.context)
              bump(id);
          }
          side.set(id, {
            raisedBy: parsed.raisedBy,
            urgency: parsed.urgency,
            about: parsed.about,
            ...(parsed.recommendation === undefined ? {} : { recommendation: parsed.recommendation }),
            ...(raiseKey === undefined ? {} : { raiseKey }),
            ...(parsed.tabs === undefined
              ? {}
              : { tabs: parsed.tabs.map((tab: RaiseTab) => ({ tab: tab.name, body: tab.body })) }),
          });
          version += 1;
          return id;
        },
      );
      return made as AskRef;
    };

    const api: AsksApiV2 = {
      raise,

      notify: (input: NoticeInput, meta) => raise({ ...input, kind: 'notice' } as RaiseInput, meta),

      async answer(ref, answer, meta) {
        const parsed = AnswerInputSchema.parse(answer);
        await mutate(caller, 'answer', [ref, parsed], meta, async by => {
          const entry = await readOne(ref);
          await requireOwnerOrLead(by, targetOf(entry), deps.lineage, 'answering');
          const spec = entry.raiser === undefined ? undefined : sources.get(entry.raiser);
          const receipt = digestOf('answer-receipt', [by, meta.requestId]);
          // The version the answerer read includes this bridge's own acts; the engine counts only its ferret's edits.
          const engineVersion = parsed.version === undefined ? undefined : parsed.version - (bumps.get(entry.id) ?? 0);
          await answerOn(
            entry,
            { ...parsed, ...(engineVersion === undefined ? {} : { version: engineVersion }) },
            receipt,
            spec?.apply,
            by,
          );
          if (parsed.effect !== 'needs-info') bump(entry.id);
        });
      },

      async close(ref, input: CloseInput, meta) {
        const parsed = CloseInputSchema.parse(input);
        await mutate(caller, 'close', [ref, parsed], meta, async by => {
          const entry = await readOne(ref);
          // A lead may also dismiss its sub-ferret's ask; any other reason is the owner's or the raiser's.
          const leads = parsed.reason === 'dismissed' && (await isOwnerOrLead(by, targetOf(entry), deps.lineage));
          if (!leads) requireOwnerOrRaiser(by, entry.raiser);
          // A closed ask closes again as a no-op.
          if (entry.row.state !== 'open') return;
          const { board, v1 } = entry;
          if (parsed.reason === 'dismissed' && leads)
            await deps.asks.ownerDismiss({ ferret: board, id: v1 as never } as V1Ref, parsed.note);
          else await deps.asks.close({ ferret: board, id: v1 as never } as V1Ref, parsed.reason);
          bump(entry.id);
        });
      },

      async snooze(ref, input: SnoozeInput, meta) {
        const parsed = SnoozeInputSchema.parse(input);
        await mutate(caller, 'snooze', [ref, parsed], meta, async by => {
          const entry = await readOne(ref);
          await requireOwnerOrLead(by, targetOf(entry), deps.lineage, 'snoozing');
          const { board, v1 } = entry;
          refuse(
            parsed.until === null
              ? await deps.agenda.unsnooze(board, v1 as never, HUMAN)
              : await deps.agenda.snooze(board, v1 as never, parsed.until, HUMAN),
          );
          bump(ref);
        });
      },

      async ownerAction(action: OwnerAction, meta) {
        const parsed = OwnerActionSchema.parse(action);
        if (!TRANSPORT_PLUGINS.has(caller))
          throw new AskForbiddenError(`owner actions are a transport's: "${caller}" may not`);
        await mutate(caller, `owner-${parsed.action}`, parsed, meta, async by => {
          requireOwner(by, 'an owner action');
          const entry = await readOne(parsed.ask);
          if (entry.board !== MACHINE_AGENDA_ID)
            throw new AskForbiddenError('these actions belong to the machine agenda');
          if (entry.row.state !== 'open') return;
          const ref = { ferret: MACHINE_AGENDA_ID, id: entry.v1 as never } as V1Ref;
          await deps.asks.ownerAction(
            parsed.action === 'snooze'
              ? { action: 'snooze', ref, until: parsed.until }
              : parsed.action === 'unsnooze'
                ? { action: 'unsnooze', ref }
                : { action: parsed.action, ref, ...(parsed.note === undefined ? {} : { note: parsed.note }) },
          );
          bump(entry.id);
        });
        return full(await readOne(parsed.ask));
      },

      registerSource(source) {
        sources.set(caller, source);
      },

      ownerAnswerBarrier: async () => await deps.agenda.ownerAnswerBarrier(),

      async answers(scope: AnswersScope, after) {
        const parsed = AnswersScopeSchema.parse(scope);
        const mine = (await readAll()).filter(entry => {
          if (entry.raiser !== caller) return false;
          if (parsed.ask !== undefined && parsed.ask !== entry.id) return false;
          if (parsed.raiseKey !== undefined && entry.entry !== keyEntry(caller, parsed.raiseKey)) return false;
          return parsed.about === undefined || JSON.stringify(entry.row.about) === JSON.stringify(parsed.about);
        });
        const answers: AskAnswerV2[] = mine.flatMap(entry =>
          answersOn(entry.board, entry.item).map(answer => {
            const raiseKey = side.get(entry.id)?.raiseKey;
            return {
              answerId: answer.id as unknown as AnswerId,
              ask: entry.id,
              by: answerers.get(answer.id) ?? 'host',
              // The engine numbers an owner answer on commit; an old one without a number sorts first (1), never as a
              // millisecond timestamp that would sit above every later sequence and make a consumer skip them (N8).
              sequence: answer.sequence ?? 1,
              answer: {
                effect: answer.effect,
                ...(answer.choice === undefined ? {} : { choice: answer.choice }),
                ...(answer.text === undefined ? {} : { text: answer.text }),
                ...(answer.values === undefined ? {} : { values: answer.values }),
              },
              at: answer.at,
              ...(raiseKey === undefined ? {} : { raiseKey }),
            };
          }),
        );
        return answersPage(answers, after, { version, now: deps.now() });
      },

      async find(query): Promise<Page<AskRow>> {
        const all = await readAll();
        const wanted =
          query.key === undefined ? all : all.filter(entry => entry.entry === keyEntry(caller, query.key as string));
        return findRows(
          wanted.map(entry => entry.row),
          query,
          { version, now: deps.now() },
        );
      },

      async show(ref) {
        try {
          return full(await readOne(ref));
        } catch (error) {
          if (error instanceof AskNotFoundError) return undefined;
          throw error;
        }
      },

      child: (async (ref: AskRef, which: AskChild, query = {}): Promise<Page<AskTab | AskMessage | AskVersion>> => {
        const entry = await readOne(ref);
        const rows: readonly (AskTab | AskMessage | AskVersion)[] = which === 'tabs' ? tabsOf(entry) : [];
        const page = slicePage(rows, query, { entity: `ask.${which}`, version, now: deps.now() });
        return which === 'tabs'
          ? page
          : { ...page, stale: { reason: `train-only bridge: ${which} are not served from today's engine until A1` } };
      }) as AsksApiV2['child'],
    };
    const tell = deps.asks.tell;
    return deps.tellers.has(caller) && tell !== undefined
      ? { ...api, tell: async (ferret, text, sendId) => await tell(ferret, text, sendId) }
      : api;
  };

  const announce = (note: V2Announcement): void => {
    const raiser = note.entry.slice(0, Math.max(0, note.entry.indexOf(':')));
    if (!RAISER_ID.test(raiser) || deps.publish === undefined) return;
    deps.publish({ ask: idFor(note.ferret, note.item), answerId: note.answerId as AnswerId, raiser });
  };

  const changed = (change: { readonly ferret: string; readonly item: string }): void =>
    deps.publishChanged?.({ ask: idFor(change.ferret, change.item) });

  return Object.assign(view, { announce, changed });
}
