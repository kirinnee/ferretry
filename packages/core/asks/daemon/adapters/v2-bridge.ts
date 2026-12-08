/**
 * TRAIN-ONLY: deleted by A1; must never reach rebuild/5.0-after.
 *
 * AsksApi v2 (`contract/v2`) served from TODAY's engine, so the consumers (C1–C6, T1) can move to v2 on
 * `train/asks-v2` while v1 still stores the asks. A1 swaps the engine for one machine `asks.sqlite` and deletes this file
 * and every v1 type; the train-merge diff check fails if `v2-bridge` survives.
 *
 * What it maps, and what it does NOT promise (all G: a guess about what a consumer's test needs, until A1):
 * - **Ids.** Today's `A<n>` is per ferret's board; v2's is machine-wide. The bridge assigns the next machine id the first
 *   time it sees `(ferret, v1 id)` (on a raise, else in a read, boards ordered by ferret id, items by number). The map is
 *   in memory: ids are stable within a daemon run and NOT across a restart.
 * - **Exactly once.** A raise is keyed in the engine by `(source, entry)` with the entry made from the raise key, else
 *   from `(caller, requestId)`, so a raise is idempotent across a restart too. Answer, close and snooze receipts, the
 *   payload digest check and the raise-key index are in memory only (lost on restart): A1's `requests` table is durable.
 * - **Find.** Reads every board's snapshot, then filters, sorts and pages in memory (`findRows`): bounded in what it
 *   returns (≤ 200 rows, ≤ 256 KiB), honest about what it is (`since` always answers `reset`), not fast. A2 is the index.
 * - **Side fields** the engine has no column for (`urgency`, `about`, `recommendation`, `raiseKey`) are kept in memory
 *   for asks raised through this bridge; any other ask reads `urgency` from its blocking flag and `about` from its board.
 * - **Authority.** Only the owner (`by` = `host` or `device:<holder>`) answers, snoozes or dismisses; a plugin's view
 *   (`by` = its id) may raise and close what it raised. A ferret's answer on its own board is A1's.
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
  type AnswerInput,
  type AskAbout,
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
  type AskTab,
  type AskVersion,
  askRefText,
  type CloseInput,
  CloseInputSchema,
  digestOf,
  findRows,
  fitRow,
  InMemoryReceipts,
  type Page,
  type RaiseInput,
  RaiseInputSchema,
  RaiseMetaSchema,
  type RequestMeta,
  RequestMetaSchema,
  type SnoozeInput,
  SnoozeInputSchema,
  AnswerInputSchema,
} from '../../contract/v2/index.ts';
import type { AgendaService } from '../lib/agenda/index.ts';

/** What the bridge needs from today's engine: the v1 port and the agenda service's owner verbs. */
export interface V2BridgeDeps {
  readonly asks: Pick<AsksApi, 'raise' | 'snapshots' | 'close' | 'ownerDismiss'>;
  readonly agenda: Pick<AgendaService, 'answer' | 'resolve' | 'needsInfo' | 'snooze' | 'unsnooze'>;
  now(): string;
}

interface Side {
  readonly urgency: number;
  readonly about: AskAbout;
  readonly recommendation?: string;
}

interface Entry {
  readonly id: AskId;
  readonly board: string;
  readonly v1: string;
  readonly item: AgendaItem | ResolvedAgendaItem;
  readonly row: AskRow;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const HUMAN = { kind: 'human' } as const;

/** The owner's acts: the host's admin token, or a paired device. */
const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');

/** `v2Bridge(deps)(caller)` is one plugin's (or route's) view; every view shares the one id map, receipts and keys. */
export function v2Bridge(deps: V2BridgeDeps): (caller: string) => AsksApiV2 {
  const byId = new Map<string, { board: string; v1: string }>();
  const byV1 = new Map<string, AskId>();
  const side = new Map<string, Side>();
  const raiseKeys = new Map<string, AskId>();
  const receipts = new InMemoryReceipts<AskId | undefined>();
  let version = 0;
  let next = 0;

  const idFor = (board: string, v1: string): AskId => {
    const key = `${board}~${v1}`;
    const known = byV1.get(key);
    if (known !== undefined) return known;
    next += 1;
    const id = AskIdSchema.parse(`A${next}`);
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
    const row = fitRow({
      id,
      ref: askRefText(id),
      type: item.kind === undefined ? 'task' : item.kind === 'info' ? 'notice' : (item.kind as AskKind),
      state,
      title: item.subject,
      urgency: extra?.urgency ?? (blocking ? 2 : 1),
      waiting: view.state === 'resting' ? 'ferret' : 'owner',
      about: extra?.about ?? (board === MACHINE_AGENDA_ID ? { kind: 'machine' } : { kind: 'ferret', ref: board }),
      ...(board === MACHINE_AGENDA_ID ? {} : { from: board }),
      raisedBy: item.raisedBy,
      at: closed ? item.resolvedAt : item.waitingSince,
      summary: item.why.slice(0, 160),
    });
    return { id, board, v1: item.id, item, row };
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

  const owner = (by: string, what: string): void => {
    if (!isOwner(by)) throw new AskForbiddenError(`${what} is the owner's; "${by}" may not`);
  };

  const mutate = async (
    caller: string,
    verb: string,
    ref: AskRef,
    payload: unknown,
    meta: RequestMeta,
    act: (by: string) => Promise<void>,
  ): Promise<void> => {
    const { requestId, by = caller } = RequestMetaSchema.parse(meta);
    await receipts.once(by, requestId, digestOf(verb, [ref, payload]), async () => {
      await act(by);
      version += 1;
      return undefined;
    });
  };

  const refuse = (result: {
    readonly ok: boolean;
    readonly error?: { readonly code: string; readonly message: string };
  }) => {
    if (!result.ok) throw new AskRefusedError(result.error?.message ?? 'refused', result.error?.code);
  };

  const answerOn = async (entry: Entry, answer: AnswerInput, receipt: string): Promise<void> => {
    const { board, v1 } = entry;
    const note = answer.text ?? null;
    const given = (response: Parameters<AgendaService['answer']>[2]) =>
      deps.agenda.answer(board, v1 as never, response, HUMAN, note, 'board', receipt, answer.version);
    switch (answer.effect) {
      case 'approve':
      case 'reject':
        return refuse(await given({ kind: 'permission', decision: answer.effect }));
      case 'choose':
        if (answer.choice === undefined) throw new AskRefusedError('choose names the choice', 'invalid');
        return refuse(await given({ kind: 'multiple-choice', choice: answer.choice }));
      case 'good':
        return refuse(await given({ kind: 'answer-review', verdict: 'good' }));
      case 'clarify':
        if (answer.values !== undefined)
          return refuse(
            await given({
              kind: 'form',
              answers: Object.entries(answer.values).map(([id, picked]) => ({ id, picked })),
            }),
          );
        if (answer.text === undefined) throw new AskRefusedError('clarify says what to clarify', 'invalid');
        return refuse(await given({ kind: 'answer-review', verdict: 'clarify', clarification: answer.text }));
      case 'done':
        return refuse(await deps.agenda.resolve(board, v1 as never, HUMAN, note, 'board', answer.version));
      case 'needs-info':
        return refuse(await deps.agenda.needsInfo(board, v1 as never, HUMAN, note));
      case 'dismiss':
        return await deps.asks.ownerDismiss({ ferret: board, id: v1 as never } as V1Ref, answer.text);
    }
  };

  const full = (entry: Entry): AskFull => {
    const { item, row, id } = entry;
    const closed = 'resolvedAt' in item;
    return {
      ...row,
      why: item.why,
      ...(side.get(id)?.recommendation === undefined ? {} : { recommendation: side.get(id)?.recommendation as string }),
      howToResolve: item.howToResolve,
      ...(item.context === undefined || item.context === null ? {} : { context: item.context }),
      ...(!closed && item.parked?.reason === 'snoozed' ? { snoozedUntil: item.parked.until } : {}),
      ...(closed ? { closedAt: item.resolvedAt } : {}),
      version: item.askVersion ?? 1,
    };
  };

  return caller => ({
    async raise(input: RaiseInput, meta) {
      const parsed = RaiseInputSchema.parse(input);
      const { requestId, raiseKey, by = caller } = RaiseMetaSchema.parse(meta);
      const made = await receipts.once(by, requestId, digestOf('raise', [parsed, raiseKey ?? null]), async () => {
        const known = raiseKey === undefined ? undefined : raiseKeys.get(raiseKey);
        if (known !== undefined) return known;
        const board = parsed.from ?? (parsed.about.kind === 'ferret' ? parsed.about.ref : MACHINE_AGENDA_ID);
        const draft: AskDraft = {
          source: parsed.raisedBy === 'agent' ? 'ferret' : 'daemon',
          entry:
            raiseKey === undefined
              ? `rq-${sha(`${by}\u0000${requestId}`).slice(0, 40)}`
              : `rk-${sha(raiseKey).slice(0, 40)}`,
          ref: {},
          kind: parsed.kind,
          subject: parsed.title,
          why: parsed.why,
          ...(parsed.howToResolve === undefined ? {} : { howToResolve: parsed.howToResolve }),
          ...(parsed.context === undefined && parsed.recommendation === undefined
            ? {}
            : {
                context: [
                  parsed.recommendation === undefined ? '' : `Recommendation: ${parsed.recommendation}`,
                  parsed.context ?? '',
                ]
                  .filter(Boolean)
                  .join('\n\n'),
              }),
          ...(parsed.options === undefined ? {} : { options: parsed.options }),
          ...(parsed.fields === undefined ? {} : { fields: parsed.fields }),
          raisedBy:
            parsed.raisedBy === 'agent' && parsed.from !== undefined
              ? { kind: 'ferret', ferret: parsed.from }
              : parsed.raisedBy === 'human'
                ? { kind: 'owner' }
                : { kind: 'daemon' },
          ferret: board,
          ...(parsed.urgency >= 2 ? { blocking: true } : {}),
        };
        const ref = await deps.asks.raise(draft);
        const id = idFor(ref.ferret, ref.id);
        side.set(id, {
          urgency: parsed.urgency,
          about: parsed.about,
          ...(parsed.recommendation === undefined ? {} : { recommendation: parsed.recommendation }),
        });
        if (raiseKey !== undefined) raiseKeys.set(raiseKey, id);
        version += 1;
        return id;
      });
      return made as AskRef;
    },

    async answer(ref, answer, meta) {
      const parsed = AnswerInputSchema.parse(answer);
      await mutate(caller, 'answer', ref, parsed, meta, async by => {
        owner(by, 'answering');
        const { requestId } = meta;
        await answerOn(await readOne(ref), parsed, digestOf('answer-receipt', [by, requestId]));
      });
    },

    async close(ref, input: CloseInput, meta) {
      const parsed = CloseInputSchema.parse(input);
      await mutate(caller, 'close', ref, parsed, meta, async by => {
        const { board, v1 } = locate(ref);
        if (parsed.reason === 'dismissed') {
          owner(by, 'dismissing');
          await deps.asks.ownerDismiss({ ferret: board, id: v1 as never } as V1Ref, parsed.note);
        } else await deps.asks.close({ ferret: board, id: v1 as never } as V1Ref, parsed.reason);
      });
    },

    async snooze(ref, input: SnoozeInput, meta) {
      const parsed = SnoozeInputSchema.parse(input);
      await mutate(caller, 'snooze', ref, parsed, meta, async by => {
        owner(by, 'snoozing');
        const { board, v1 } = locate(ref);
        refuse(
          parsed.until === null
            ? await deps.agenda.unsnooze(board, v1 as never, HUMAN)
            : await deps.agenda.snooze(board, v1 as never, parsed.until, HUMAN),
        );
      });
    },

    async find(query): Promise<Page<AskRow>> {
      return findRows(
        (await readAll()).map(entry => entry.row),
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

    child: (async (ref: AskRef, which: AskChild): Promise<Page<AskTab | AskMessage | AskVersion>> => {
      const entry = await readOne(ref);
      const page = { v: 1 as const, entity: `ask.${which}`, next: null, version, indexedAt: deps.now() };
      if (which === 'tabs')
        return { ...page, rows: (entry.item.tabs ?? []).map(tab => ({ tab: tab.name, body: tab.body })) };
      return {
        ...page,
        rows: [],
        stale: { reason: `train-only bridge: ${which} are not served from today's engine until A1` },
      };
    }) as AsksApiV2['child'],
  });
}
