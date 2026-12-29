/**
 * THE LIST ON THE NOTICE "12 ferrets are due to be deleted" (`ask:due-ferrets`), and of every archived ferret in Settings: read from the
 * daemon now and never from the notice's own old words, with a Keep press beside each and one for all. A kept ferret is deleted by nothing; a
 * second press lets go of it, by a door of its own that asks for the right deleting asks for.
 * Got it stays the Agenda's own button under it: it says that the owner has seen the list, and only then the seven days begin.
 */
import { useRead } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { AppComponent, RendererProps, SettingsProps } from '@ferretry/kernel/manifest';
import { Check } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import {
  DELETE_WARNING_KEY,
  type DueFerret,
  type DueFerretsView,
  DueFerretsViewSchema,
  type DueScope,
  type KeepFerrets,
} from '../../contract/index.ts';
import { callFailure, type FerretsClient } from '../lib/client.ts';

const ValueSchema = z.object({ raiseKey: z.string(), context: z.string().optional() });

/** How many rows stand there before "Show all": a phone's screen, not a wall. */
const FIRST = 10;

const day = (at: string): string =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const nameOf = (ferret: DueFerret): string =>
  ferret.name === undefined ? 'A ferret' : ferret.name.charAt(0).toUpperCase() + ferret.name.slice(1);

/** The notice's sentences without its list: the list below is the living one. */
const sentences = (context: string | undefined): readonly string[] =>
  (context ?? '').split('\n').filter(line => line.trim() !== '' && !line.startsWith('- '));

function Row({
  ferret,
  busy,
  press,
}: {
  readonly ferret: DueFerret;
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
      </span>
      <Button
        aria-label={ferret.kept ? `${name} is kept. Press to let it go.` : `Keep ${name}`}
        aria-pressed={ferret.kept}
        // One width for both words, so no line of the list jumps under the finger.
        className="min-w-20 shrink-0 justify-center"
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
  return begins === 'unseen'
    ? `${rule} The first time you get a notice, and nothing goes until 7 days after your Got it on it.`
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
}: {
  readonly client: FerretsClient;
  readonly scope: DueScope;
  readonly label: string;
  readonly none: string;
  readonly before: (view: DueFerretsView | undefined) => readonly string[];
  readonly after?: readonly string[];
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const [all, setAll] = useState(false);
  const {
    value: view,
    error,
    set,
  } = useRead(
    async call =>
      DueFerretsViewSchema.parse(await client.call<unknown>('GET /v1/archived-ferrets', { ...call, query: { scope } })),
    [client, scope],
  );
  /** `one`: the ferret beside whose name was pressed; `undefined`: every one there is in the moment of the press. */
  const press = (keep: boolean, one?: DueFerret): void => {
    setBusy(true);
    setRefusal(undefined);
    const body: KeepFerrets = { ferrets: one === undefined ? 'all' : [one.id], scope };
    client
      .call<unknown>(keep ? 'POST /v1/archived-ferrets/keep' : 'POST /v1/archived-ferrets/let-go', { body })
      .then(answer => {
        const next = DueFerretsViewSchema.parse(answer);
        set(() => next);
        // Deleted, or woken by a message, between the reading and the press: never said to be kept.
        if (keep && one !== undefined && !next.ferrets.some(({ id }) => id === one.id))
          setRefusal(`${nameOf(one)} is not in this list any more, so it was not kept.`);
      })
      .catch((reason: unknown) => setRefusal(String(callFailure(reason)?.message ?? 'The computer did not answer.')))
      .finally(() => setBusy(false));
  };
  const kept = view?.ferrets.filter(ferret => ferret.kept).length ?? 0;
  const everyOne = view !== undefined && kept === view.ferrets.length;
  const shown = view === undefined || all ? (view?.ferrets ?? []) : view.ferrets.slice(0, FIRST);
  return (
    <section
      aria-label={label}
      className="flex min-w-0 flex-col gap-sm"
      data-due-ferrets={view === undefined ? undefined : scope}
    >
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
              {kept === 0 ? 'None is kept' : `${String(kept)} of ${String(view.ferrets.length)} kept`}
            </span>
            <Button disabled={busy} onClick={() => press(!everyOne)} size="sm" type="button" variant="secondary">
              {everyOne ? 'Keep none' : `Keep all ${String(view.total)}`}
            </Button>
          </div>
          <ul className="m-0 flex list-none flex-col p-0">
            {shown.map(ferret => (
              <Row key={ferret.id} busy={busy} ferret={ferret} press={keep => press(keep, ferret)} />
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
          {refusal === undefined ? null : (
            <p className="m-0 break-words text-meta text-warn" role="alert">
              {refusal}
            </p>
          )}
        </div>
      )}
      <Words lines={after} />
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
