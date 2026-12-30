import {
  HUNG_ACTS_READ,
  type AnswerInput,
  type AskId,
  type FerretRequest,
  type HungAct,
  type ItemPage,
  hungThingOf,
  requestSaid,
  type ShownRequest,
} from '../../../contract/v2/index.ts';
import { idText } from '../store/rows.ts';
import type { FerretRequestDb, HeldDb, ShownDb } from './statements.ts';

/** What each yes and no is called where it is pressed. Everything else that was said is `other`: the ferret goes on with it. */
const YES: ReadonlySet<string> = new Set(['approve']);
const NO: ReadonlySet<string> = new Set(['not-now']);

const saidOf = (answer: AnswerInput | undefined): 'yes' | 'no' | 'other' => {
  if (answer === undefined || answer.effect === 'dismiss') return 'other';
  if (answer.effect === 'approve') return 'yes';
  if (answer.effect === 'reject') return 'no';
  return YES.has(answer.choice ?? '') ? 'yes' : NO.has(answer.choice ?? '') ? 'no' : 'other';
};

function actOf(row: HeldDb): HungAct | undefined {
  const thing = hungThingOf({ raiser: row.raiser, raiseKey: row.raise_key });
  if (thing === undefined) return undefined;
  const base = { id: idText(row.id), ...thing, asked: row.version, title: row.title };
  if (row.state === 'open') return { ...base, state: row.rests === 1 ? 'resting' : 'open' };
  const answer = row.answer_json === null ? undefined : (JSON.parse(row.answer_json) as AnswerInput);
  // What a person types beside a setting may be the value it holds: only the label is told again.
  const typed = thing.kind === 'setting' ? undefined : answer?.text;
  return {
    ...base,
    state: 'ended',
    ended: {
      // The yes was given where the thing itself stands (the task's own page): the question ended with it, and nobody answered the question.
      said: answer === undefined && row.close_reason === 'approved' ? 'yes' : saidOf(answer),
      words: [row.label ?? undefined, typed].filter(each => each !== undefined).join(': '),
      at: (row.closed_at ?? '') as never,
      ...(answer === undefined || row.answered_by === null ? {} : { by: row.answered_by }),
    },
  };
}

/** The Requests an item shows: numbers and how they stand, so a reader of the item learns no word of one it may not read. */
export function shownRead(shown: readonly ShownDb[]): { readonly requests?: readonly ShownRequest[] } {
  if (shown.length === 0) return {};
  return {
    requests: shown.map((row): ShownRequest => {
      if (row.state === 'open') return { id: idText(row.id), state: 'open' };
      const answer = row.answer_json === null ? undefined : (JSON.parse(row.answer_json) as AnswerInput);
      return {
        id: idText(row.id),
        state: 'ended',
        ended: {
          said: requestSaid({
            raiser: row.raiser,
            raiseKey: row.raise_key,
            closeReason: row.close_reason,
            yes: row.yes === null ? undefined : (JSON.parse(row.yes) as readonly string[]),
            answer: answer as
              | { readonly effect?: string; readonly choice?: string; readonly text?: string }
              | undefined,
          }),
          at: (row.closed_at ?? '') as never,
          ...(answer === undefined || row.answered_by === null ? {} : { by: row.answered_by }),
        },
      };
    }),
  };
}

/** The id of a tab the machine adds: the file of a ferret that read the item brings it back, and that is no word of the ferret's. */
export const actTabId = ({ kind, thing }: Pick<HungAct, 'kind' | 'thing'>): string => `${kind}-${thing.toLowerCase()}`;

/**
 * The page of an item with a tab for each thing whose yes stands on it: an item that only names its task has none of its own, and the button needs the
 * text beside it. One written with no tabs has some then, so it does not say `leftOut: tabs` any more: a page draws none of those it is told to leave out.
 * Only read so: what the ferret wrote stays as it is.
 */
export function withActTabs<P extends { readonly tabs?: ItemPage['tabs']; readonly leftOut?: ItemPage['leftOut'] }>(
  page: P,
  acts: readonly HungAct[],
): P {
  const tabs = page.tabs ?? [];
  const missing = acts.filter(
    (act, at) =>
      (act.kind === 'spec' || act.kind === 'design') &&
      !tabs.some(tab => 'fromWork' in tab && tab.fromWork === act.kind && tab.task === act.thing) &&
      acts.findIndex(each => each.kind === act.kind && each.thing === act.thing) === at,
  );
  if (missing.length === 0) return page;
  const taken = new Set(tabs.map(tab => tab.id));
  const added = missing.map(({ kind, thing }) => {
    const id = actTabId({ kind, thing });
    return { id: taken.has(id) ? `${id}-yes` : id, fromWork: kind as 'spec' | 'design', task: thing };
  });
  const leftOut = page.leftOut?.filter(part => part !== 'tabs');
  return { ...page, ...(leftOut === undefined ? {} : { leftOut }), tabs: [...tabs, ...added] };
}

/** The acts of an item and, for a question that is one itself, the item it stands on: what a read of either adds. */
export function actsRead(
  held: readonly HeldDb[],
  on: readonly { readonly id: number }[],
  rests: boolean,
): { readonly hung?: readonly HungAct[]; readonly hungMore?: true; readonly on?: AskId; readonly rests?: true } {
  const acts = held.slice(0, HUNG_ACTS_READ).flatMap(row => actOf(row) ?? []);
  return {
    ...(acts.length === 0 ? {} : { hung: acts }),
    ...(held.length > HUNG_ACTS_READ ? { hungMore: true as const } : {}),
    ...(on[0] === undefined ? {} : { on: idText(on[0].id) }),
    ...(rests ? { rests: true as const } : {}),
  };
}

/** The Requests of a ferret as its chat shows them: each as an item shows it, with its title and when it was raised. */
export function ferretRequestsRead(rows: readonly FerretRequestDb[]): readonly FerretRequest[] {
  const stands = shownRead(rows).requests ?? [];
  return rows.map((row, at): FerretRequest => {
    const shown = stands[at] as ShownRequest;
    return {
      id: shown.id,
      title: row.title,
      at: row.raised_at as never,
      state: shown.state,
      ...(shown.ended === undefined ? {} : { ended: shown.ended }),
    };
  });
}
