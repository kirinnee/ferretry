/**
 * THE LIST ON THE NOTICE "12 ferrets are due to be deleted" (`ask:due-ferrets`), and of every archived ferret in Settings: read from the
 * daemon now and never from the notice's own old words, with a Keep press beside each and one for all. A kept ferret is deleted by nothing; a
 * second press lets go of it, by a door of its own that asks for the right deleting asks for. One that was let go stays a day more, and says so
 * once deleting has begun; a second tap of the same finger never lets go of what the first one kept.
 * Under it, on the item only, the two answers: delete them in 7 days, or never delete any. Closing the item is neither. What the answer has led to
 * stands OVER the list, and is brought in sight after the press: under fourteen ferrets nobody would read it.
 */
import { useRead } from '@ferretry/app';
import { ActionRow, Button } from '@ferretry/app/ui';
import type { AppComponent, RendererProps, SettingsProps } from '@ferretry/kernel/manifest';
import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  DELETE_WARNING_KEY,
  type DeletingChoice,
  type DueFerret,
  type DueFerretsView,
  DueFerretsViewSchema,
  type DueScope,
  type KeepFerrets,
} from '../../contract/index.ts';
import { callFailure, type FerretsClient } from '../lib/client.ts';

const ValueSchema = z.object({ ask: z.string().optional(), raiseKey: z.string(), context: z.string().optional() });

/** How many rows stand there before "Show all": a phone's screen, not a wall. */
const FIRST = 10;
/** For so long after a Keep was answered the same button does not let go: the second tap of one finger. */
const SAME_FINGER_MS = 800;

const day = (at: string): string =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** `tomorrow, Dec 30`: the moment is less than a day away, so it is today or tomorrow. */
const soon = (at: string): string =>
  `${day(at) === day(new Date().toISOString()) ? 'today' : 'tomorrow'}, ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

const nameOf = (ferret: DueFerret): string =>
  ferret.name === undefined ? 'A ferret' : ferret.name.charAt(0).toUpperCase() + ferret.name.slice(1);

/** The notice's sentences without its list: the list below is the living one. */
const sentences = (context: string | undefined): readonly string[] =>
  (context ?? '').split('\n').filter(line => line.trim() !== '' && !line.startsWith('- '));

function Row({
  ferret,
  goes,
  busy,
  press,
}: {
  readonly ferret: DueFerret;
  /** When it is deleted, where only the day after it was let go still holds it. */
  readonly goes: string | undefined;
  readonly busy: boolean;
  readonly press: (keep: boolean) => void;
}) {
  const name = nameOf(ferret);
  return (
    <li
      className="flex min-w-0 items-center gap-sm border-b border-border-soft py-xs"
      data-due-ferret={ferret.id}
      data-kept={ferret.kept ? '' : undefined}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="min-w-0 break-words text-cell text-fg">
          <b className="font-semibold">{name}</b>
          {ferret.title === undefined ? null : ` ${ferret.title}`}
        </span>
        <span className="min-w-0 break-words text-meta text-muted">
          {ferret.folder === undefined ? '' : `${ferret.folder} · `}stopped {day(ferret.endedAt)}
        </span>
        {goes === undefined ? null : (
          <span className="min-w-0 break-words text-meta text-warn" data-goes="">
            Let go: goes {soon(goes)}. Press Keep to save it.
          </span>
        )}
      </span>
      <Button
        aria-label={ferret.kept ? `${name} is kept. Press to let it go.` : `Keep ${name}`}
        aria-pressed={ferret.kept}
        // One width for both words, so no line of the list jumps under the finger.
        className="w-20 shrink-0 justify-center"
        disabled={busy}
        onClick={() => press(!ferret.kept)}
        size="sm"
        type="button"
        variant={ferret.kept ? 'primary' : 'secondary'}
      >
        {ferret.kept ? <Check aria-hidden="true" className="size-4" /> : null}
        {ferret.kept ? 'Kept' : 'Keep'}
      </Button>
    </li>
  );
}

/** When a ferret goes that only its day still holds: deleting has begun, and it is past its age by then. */
export function goesOn(ferret: DueFerret, { deleteAfterMs, begins }: DueFerretsView): string | undefined {
  if (ferret.staysUntil === undefined || typeof deleteAfterMs !== 'number' || begins !== undefined) return undefined;
  return Date.parse(ferret.endedAt) + deleteAfterMs <= Date.parse(ferret.staysUntil) ? ferret.staysUntil : undefined;
}

/** What the big button does, said on it: how many go, and when. */
export function deleteWords({ total, kept }: Pick<DueFerretsView, 'total' | 'kept'>): string {
  if (kept >= total) return 'Keep these, delete later ones';
  if (kept > 0) return `Delete ${String(total - kept)} in 7 days`;
  return total === 1 ? 'Delete it in 7 days' : 'Delete them in 7 days';
}

/** What the owner's answer has led to. */
function answeredWords({ deleteAfterMs, begins }: DueFerretsView): string | undefined {
  if (deleteAfterMs === null) return 'No ferret is deleted by age now.';
  return begins === undefined || begins === 'asks'
    ? undefined
    : `The first ones go on ${day(begins)}. You can keep one until then, here or in Settings › Old ferrets.`;
}

/** When the setting deletes, and what holds it back: said over the list in Settings, where no notice says it. */
export function whenWords({ deleteAfterMs, begins }: DueFerretsView): string {
  if (deleteAfterMs === undefined)
    return 'The computer has just started. In a minute this page says when a ferret is deleted.';
  if (deleteAfterMs === null)
    return 'No ferret is deleted by age: deleteAfter is off for ferret in config/retention.yaml. A kept one is not deleted by a command either.';
  const hours = Math.round(deleteAfterMs / 3_600_000);
  const age = hours % 24 === 0 ? (hours === 24 ? '1 day' : `${String(hours / 24)} days`) : `${String(hours)} hours`;
  const rule = `Each one is deleted ${age} after it stopped, unless you keep it.`;
  if (begins === undefined) return rule;
  return begins === 'asks'
    ? `${rule} First you are asked on the agenda, and nothing goes until 7 days after your yes.`
    : `${rule} Nothing goes before ${day(begins)}.`;
}

const Words = ({ lines }: { readonly lines: readonly string[] }) =>
  lines.map(line => (
    <p key={line} className="m-0 break-words text-cell text-fg">
      {line}
    </p>
  ));

/** The list of one scope with its presses; `before` and `after` are the notice's own sentences around it. */
function KeepList({
  client,
  scope,
  label,
  none,
  before,
  after = [],
  ask,
}: {
  readonly client: FerretsClient;
  readonly scope: DueScope;
  readonly label: string;
  readonly none: string;
  readonly before: (view: DueFerretsView | undefined) => readonly string[];
  readonly after?: readonly string[];
  /** The item this list stands on: its two buttons are drawn while it is the one that asks. Absent in Settings. */
  readonly ask?: string | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const [all, setAll] = useState(false);
  const lastKept = useRef<{ readonly id: string; readonly at: number }>(undefined);
  const {
    value: view,
    error,
    set,
  } = useRead(
    async call =>
      DueFerretsViewSchema.parse(await client.call<unknown>('GET /v1/archived-ferrets', { ...call, query: { scope } })),
    [client, scope],
  );
  const send = (route: string, body: KeepFerrets | DeletingChoice, then?: (next: DueFerretsView) => void): void => {
    setBusy(true);
    setRefusal(undefined);
    client
      .call<unknown>(route, { body })
      .then(answer => {
        const next = DueFerretsViewSchema.parse(answer);
        set(() => next);
        then?.(next);
      })
      .catch((reason: unknown) => setRefusal(String(callFailure(reason)?.message ?? 'The computer did not answer.')))
      .finally(() => setBusy(false));
  };
  /** `one`: the ferret beside whose name was pressed; `undefined`: every one there is in the moment of the press. */
  const press = (keep: boolean, one?: DueFerret): void => {
    const last = lastKept.current;
    if (!keep && last !== undefined && last.id === one?.id && performance.now() - last.at < SAME_FINGER_MS) return;
    send(
      keep ? 'POST /v1/archived-ferrets/keep' : 'POST /v1/archived-ferrets/let-go',
      { ferrets: one === undefined ? 'all' : [one.id], scope },
      next => {
        if (keep && one !== undefined) lastKept.current = { id: one.id, at: performance.now() };
        // Deleted, or woken by a message, between the reading and the press: never said to be kept.
        if (keep && one !== undefined && !next.ferrets.some(({ id }) => id === one.id))
          setRefusal(`${nameOf(one)} is not in this list any more, so it was not kept.`);
      },
    );
  };
  const asks = view !== undefined && ask !== undefined && view.ask === ask && view.begins === 'asks';
  const answered = view === undefined || ask === undefined || asks ? undefined : answeredWords(view);
  const told = useRef<HTMLParagraphElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asks) asked.current = true;
    else if (asked.current && answered !== undefined) {
      asked.current = false;
      told.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [asks, answered]);
  const shown = view === undefined || all ? (view?.ferrets ?? []) : view.ferrets.slice(0, FIRST);
  return (
    <section
      aria-label={label}
      className="flex min-w-0 flex-col gap-sm"
      data-due-ferrets={view === undefined ? undefined : scope}
    >
      {answered === undefined ? null : (
        <p className="m-0 break-words text-ui font-semibold text-fg" data-deleting="answered" ref={told} role="status">
          {answered}
        </p>
      )}
      <Words lines={before(view)} />
      {view === undefined ? (
        <p className="m-0 text-meta text-muted" role={error === undefined ? 'status' : 'alert'}>
          {error === undefined ? 'Reading the list…' : 'The list cannot be read now.'}
        </p>
      ) : view.total === 0 ? (
        <p className="m-0 text-cell text-fg" role="status">
          {none}
        </p>
      ) : (
        <div className="kt-panel flex min-w-0 flex-col gap-xs p-panel">
          <div className="flex min-w-0 items-center gap-sm">
            <span className="min-w-0 flex-1 text-meta text-muted" role="status">
              {view.kept === 0 ? 'None is kept' : `${String(view.kept)} of ${String(view.total)} kept`}
            </span>
            <Button
              disabled={busy || view.kept >= view.total}
              onClick={() => press(true)}
              size="sm"
              type="button"
              variant="secondary"
            >
              Keep all {String(view.total)}
            </Button>
          </div>
          <ul className="m-0 flex list-none flex-col p-0">
            {shown.map(ferret => (
              <Row
                key={ferret.id}
                busy={busy}
                ferret={ferret}
                goes={goesOn(ferret, view)}
                press={keep => press(keep, ferret)}
              />
            ))}
          </ul>
          {shown.length < view.ferrets.length ? (
            <Button onClick={() => setAll(true)} size="sm" type="button" variant="secondary">
              Show all {String(view.ferrets.length)}
            </Button>
          ) : null}
          {view.total > view.ferrets.length ? (
            <p className="m-0 text-meta text-muted">
              These are the first {String(view.ferrets.length)} of {String(view.total)}, the ones that stopped first.
            </p>
          ) : null}
          {/* Never where "Keep all" stands: a second tap there must not let all of them go. It stays when none is kept, so nothing moves up under the finger. */}
          <Button
            className="self-start"
            disabled={busy || view.kept === 0}
            onClick={() => press(false)}
            size="sm"
            type="button"
            variant="secondary"
          >
            Keep none
          </Button>
        </div>
      )}
      <Words lines={after} />
      {refusal === undefined ? null : (
        <p className="m-0 break-words text-ui text-warn" role="alert">
          {refusal}
        </p>
      )}
      {asks ? (
        <ActionRow
          primary={
            <Button
              data-deleting="begin"
              disabled={busy}
              onClick={() => send('POST /v1/archived-ferrets/deleting', { choice: 'begin', ask })}
              type="button"
              variant="destructive"
            >
              {deleteWords(view)}
            </Button>
          }
          secondary={
            <Button
              data-deleting="never"
              disabled={busy}
              onClick={() => send('POST /v1/archived-ferrets/deleting', { choice: 'never' })}
              type="button"
            >
              Never delete any
            </Button>
          }
        />
      ) : null}
    </section>
  );
}

export const createDueFerretsView = (client: FerretsClient) =>
  function DueFerrets({ value }: RendererProps): ReactNode {
    const parsed = ValueSchema.safeParse(value);
    if (!parsed.success || !parsed.data.raiseKey.startsWith(`${DELETE_WARNING_KEY}:`)) return null;
    const [first, ...rest] = sentences(parsed.data.context);
    return (
      <KeepList
        after={rest}
        ask={parsed.data.ask}
        before={() => (first === undefined ? [] : [first])}
        client={client}
        label="Ferrets due to be deleted"
        none="Nothing is due to be deleted now."
        scope="due"
      />
    );
  };

/** Settings › ‹machine› › Old ferrets: the same list for every archived ferret, so one that is not due yet can be kept too. */
export const createOldFerretsSettings = (client: FerretsClient): AppComponent<SettingsProps> =>
  function OldFerrets() {
    return (
      <KeepList
        before={view => (view === undefined ? [] : [whenWords(view)])}
        client={client}
        label="Old ferrets"
        none="No ferret is archived."
        scope="archived"
      />
    );
  };
