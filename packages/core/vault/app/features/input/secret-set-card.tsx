/**
 * THE CARD OF MANY SECRETS (docs/input-requests.md, "Typed secrets and ordinary rows on one card").
 *
 * One request, up to 12 rows. A SECRET row is a name the owner types a value for; it goes straight to the Vault and is
 * never shown to the ferret. An ORDINARY row is a plain question whose answer the ferret reads. The two are drawn so they can
 * never be taken for each other: the kind of a row is read from the request's own rows, never from a word the ferret wrote,
 * and each ordinary row carries a fixed tag saying the ferret reads it.
 *
 * THE VALUES ARE HELD ONLY IN THE UNCONTROLLED BOXES. React state keeps whether a box has something in it (a boolean), never
 * what. The boxes are emptied the moment Send is pressed (not when the daemon answers), when the page is hidden and when the
 * card goes away. A row that was refused therefore asks again; a row that was written is locked and is never sent again.
 *
 * The press is tied to what the owner saw: it carries the digest of the facts the card was drawn from, so a store that
 * changed since (a name that gained a value) redraws the card, empty, and writes nothing.
 */
import { RequestButtons } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type InputRequest, type SecretRow, type SecretRowResult, padInputValue } from '../../../contract/index.ts';
import { cancelInput, deliverInput } from '../../lib/input-api.ts';
import { inputFailure } from '../../lib/input-card.ts';
import type { VaultClient } from '../../shell.tsx';

/** The one fixed line under the card's heading. It is TRUE: a ferret may use a stored secret in a command it writes itself. */
export const SET_PROMISE = 'Goes straight to the Vault. The ferret is not shown it, but can use it in commands.';
/** A help, not a protection: a plain answer goes to the ferret whatever it is called. */
const ASKS_FOR_A_SECRET = /pass(word|phrase)|secret|token|api.?key/iu;
const SECRET_HELP = 'This is a plain answer and the ferret reads it. A password belongs in a secret row.';
/** A failure the daemon ANSWERED (a status of 400 or more and a machine code) is final; a dropped connection is not an answer. */
function daemonAnswered(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const { status, code, carrier } = cause as Record<string, unknown>;
  return carrier !== true && typeof status === 'number' && status >= 400 && typeof code === 'string';
}

/** The tag every ordinary row carries. */
export const READS_TAG = 'The ferret reads this answer.';
const ANY_SITE_NOTE = 'It may be used with any site. Limit it in Settings › Secrets.';
const MACHINE_NOTE = 'Every ferret on this computer can use it.';
const PROJECT_NOTE = 'Ferrets of this project can use it.';
const FERRET_NOTE = 'Only this ferret can use it, and it ends with the ferret unless you keep it.';
const HIDES_NOTE = 'Your computer-wide value stays. Ferrets of this scope get this one.';

type SecretRowOf = Extract<SecretRow, { readonly kind: 'secret' }>;
type Fact = Extract<NonNullable<InputRequest['observed']>, { readonly kind: 'secrets' }>['rows'][number];

export interface SecretSetCardProps {
  readonly request: InputRequest;
  readonly client: VaultClient;
  readonly agentName?: string;
  readonly onDone: () => void;
  readonly onRefresh?: () => void;
  readonly onHold?: (holding: boolean, settled?: string) => void;
  readonly embedded?: boolean;
}

const isSecret = (row: SecretRow): row is SecretRowOf => row.kind === 'secret';

/** Where a row's secret applies, in the owner's words. */
const scopeNote = (fact: Pick<Fact, 'scope'> | undefined): string =>
  fact?.scope === 'project' ? PROJECT_NOTE : fact?.scope === 'ferret' ? FERRET_NOTE : MACHINE_NOTE;

export function SecretSetCard({ request, client, agentName, onDone, onRefresh, onHold, embedded }: SecretSetCardProps) {
  const target = request.target;
  const rows = target.kind === 'secrets' ? target.rows : [];
  const facts = request.observed?.kind === 'secrets' ? request.observed.rows : undefined;
  const results = request.results ?? [];
  const written = useMemo(
    () => new Set(results.filter(result => result.status === 'saved' || result.status === 'replaced').map(r => r.id)),
    [results],
  );
  const nodes = useRef(new Map<string, HTMLInputElement>());
  const formRef = useRef<HTMLFormElement>(null);
  const [filled, setFilled] = useState<Readonly<Record<string, boolean>>>({});
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [emptied, setEmptied] = useState(false);

  const clear = useCallback((): void => {
    for (const node of nodes.current.values()) node.value = '';
    setFilled({});
  }, []);

  // A page sent to the background drops what was typed: nobody is watching it.
  useEffect(() => {
    const hide = (): void => {
      if (document.visibilityState !== 'hidden') return;
      // The line says only THAT boxes were emptied: no name, no value, no length.
      if ([...nodes.current.values()].some(node => node.value !== '')) setEmptied(true);
      clear();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      for (const node of nodes.current.values()) node.value = '';
    };
  }, [clear]);

  // A card redrawn from different facts (the store changed) starts empty and unticked: nothing the owner typed is carried over.
  const digest = request.observedDigest;
  const seenDigest = useRef(digest);
  useEffect(() => {
    if (seenDigest.current === digest) return;
    seenDigest.current = digest;
    clear();
    setTicked(new Set());
  }, [digest, clear]);

  const secretRows = rows.filter(isSecret);
  const typedAny = secretRows.some(row => !written.has(row.id) && filled[row.id] === true);
  const answeredAny = Object.values(answers).some(text => text !== '');
  const left = secretRows.filter(row => !written.has(row.id)).length;
  const nothingToDo = !typedAny && !answeredAny && written.size === 0;
  // A row the daemon refused and that is not written: after a half-done press nothing else near the button says it, and a second press
  // with its box empty would end the card without it.
  const refusedRows = secretRows.filter(
    row => !written.has(row.id) && results.find(result => result.id === row.id)?.status === 'refused',
  );
  const notSaved =
    refusedRows.length === 0
      ? null
      : notSavedWords(
          written.size,
          refusedRows.map(row => ({
            name: row.name,
            exists: facts?.find(fact => fact.id === row.id)?.exists === true,
          })),
        );
  // ONE line stands above the button: a refused row first, then a failed press, then the note that the boxes were emptied.
  const line =
    notSaved ??
    failure ??
    (emptied ? 'Emptied because you left this page. Save each one before you go for the next.' : null);
  const typedCount = secretRows.filter(row => !written.has(row.id) && filled[row.id] === true).length;
  const wouldStayEmpty = left - typedCount;
  const finishWords =
    written.size === 0 && !typedAny ? 'Finish without any' : `Finish without the other ${wouldStayEmpty}`;
  const refusedKey = refusedRows.map(row => row.id).join(',');
  useEffect(() => {
    // The refused row comes into view; the line above the button is where the next press is.
    if (refusedKey === '') return;
    formRef.current
      ?.querySelector(`[data-input-row="${refusedKey.split(',')[0]}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [refusedKey]);
  const off = sending || request.observed === undefined;

  const pending = useRef<{ readonly id: string; readonly finish: boolean } | null>(null);
  /** A press that FINISHES (ends the card, empty rows read "not given") is its own press with its own body field; the main button (Save) never does. */
  const send = async (event: FormEvent, finishWith = false): Promise<void> => {
    event.preventDefault();
    if (off || request.observedDigest === undefined) return;
    // SAVE NEVER ENDS THE CARD: a double tap on Save can only save again. Ending is the other button, a press of its own.
    const finish = finishWith === true;
    const fields: { field: string; padded: string }[] = [];
    for (const row of secretRows) {
      const value = nodes.current.get(row.id)?.value ?? '';
      if (written.has(row.id) || value === '') continue;
      fields.push({ field: row.id, padded: padInputValue(value) });
    }
    for (const row of rows.filter(each => !isSecret(each))) {
      const text = answers[row.id] ?? '';
      if (text !== '') fields.push({ field: row.id, padded: padInputValue(text) });
    }
    const replace = secretRows.filter(row => ticked.has(row.id) && !written.has(row.id)).map(row => row.id);
    // The boxes are emptied NOW: the values are in `fields` only, for the length of this call.
    clear();
    setSending(true);
    setFailure(null);
    setEmptied(false);
    onHold?.(true);
    // A lost answer keeps its press id; a press of another kind (save, then finish) is a new press.
    const press = pending.current?.finish === finish ? pending.current : { id: crypto.randomUUID(), finish };
    pending.current = press;
    try {
      const result = await deliverInput(client, request, {
        deliveryId: press.id,
        observedDigest: request.observedDigest,
        submit: false,
        ...(fields.length === 0 ? {} : { fields }),
        ...(replace.length === 0 ? {} : { replace }),
        ...(finish ? { finish: true } : {}),
      } as Parameters<typeof deliverInput>[2]);
      pending.current = null;
      if (result.state === 'pending') {
        onHold?.(false);
        onRefresh?.();
      } else {
        onHold?.(false, 'Saved.');
        onDone();
      }
    } catch (cause) {
      const text = inputFailure(cause, 'secret').text;
      // A refusal the daemon gave is final for that press: the next press is a new one. A lost answer keeps its id.
      if (daemonAnswered(cause)) pending.current = null;
      setFailure(text);
      onHold?.(false);
      onRefresh?.();
    } finally {
      setSending(false);
    }
  };

  const cancel = async (): Promise<void> => {
    setSending(true);
    try {
      await cancelInput(client, request);
      onHold?.(false, 'Dismissed.');
      onDone();
    } catch (cause) {
      setFailure(inputFailure(cause, 'secret').text);
    } finally {
      setSending(false);
    }
  };

  const formId = useId();
  const who = agentName ?? 'The ferret';
  return (
    <form
      aria-label="Secrets for a ferret"
      id={formId}
      className="flex min-w-0 flex-col gap-3"
      data-input-secret-set=""
      data-takes-value=""
      ref={formRef}
      onSubmit={event => void send(event)}
    >
      {embedded === true ? null : <h2 className="m-0 text-ui font-semibold text-fg">{who} needs secrets</h2>}
      {/* The ferret's own words about the whole ask, as plain text and marked as its words: he reads WHY before he gives a secret. */}
      <p className="m-0 text-meta text-muted" data-input-agent-says="">
        {who} says: “{request.prompt}”
      </p>
      <p className="m-0 text-ui text-fg" data-input-set-promise="">
        {SET_PROMISE}
      </p>
      <p className="m-0 text-meta text-muted">
        Save what you have; the request stays open until you finish. One press saves every row you filled.
      </p>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map(row =>
          isSecret(row) ? (
            <SecretRowView
              key={row.id}
              fact={facts?.find(fact => fact.id === row.id)}
              nodes={nodes}
              off={off}
              onFilled={has => {
                setFilled(previous => ({ ...previous, [row.id]: has }));
                if (has) setEmptied(false);
              }}
              onTick={on =>
                setTicked(previous => {
                  const next = new Set(previous);
                  if (on) next.add(row.id);
                  else next.delete(row.id);
                  return next;
                })
              }
              result={results.find(result => result.id === row.id)}
              row={row}
              ticked={ticked.has(row.id)}
            />
          ) : (
            <OrdinaryRowView
              key={row.id}
              off={off}
              onAnswer={text => setAnswers(previous => ({ ...previous, [row.id]: text }))}
              row={row}
              value={answers[row.id] ?? ''}
            />
          ),
        )}
      </ul>
      {/* Save takes only what was typed into a box that stands here, so it does not wait for the end of a long card: a person may save the first of
          twelve and go for the next. Finish ends the card without the rest, so it waits until all of it was in sight. */}
      <RequestButtons
        says={
          line === null ? null : (
            <p className="m-0 text-ui text-err" data-input-failure="" role="alert">
              {line}
            </p>
          )
        }
      >
        {look => (
          <div className="flex flex-wrap items-center justify-end gap-2" data-input-actions="">
            <Button
              className="min-h-[44px]"
              data-input-cancel=""
              data-request-at-once=""
              disabled={sending}
              onClick={() => void cancel()}
              type="button"
            >
              Dismiss
            </Button>
            {wouldStayEmpty > 0 && (!nothingToDo || refusedRows.length > 0)
              ? (look ?? (
                  <Button
                    className="min-h-[44px]"
                    data-input-finish=""
                    disabled={off}
                    onClick={event => void send(event as unknown as FormEvent, true)}
                    type="button"
                  >
                    {finishWords}
                  </Button>
                ))
              : null}
            <Button
              busy={sending}
              busyLabel="Saving…"
              className="min-h-[44px] justify-center"
              data-input-send=""
              data-request-at-once=""
              disabled={off || !typedAny}
              form={formId}
              type="submit"
              variant="primary"
            >
              {typedAny ? `Save ${typedCount}` : 'Save'}
            </Button>
          </div>
        )}
      </RequestButtons>
    </form>
  );
}

/** The one line above the button after a half-done press: how many were saved and which were not, by name, never a value. */
function notSavedWords(saved: number, refused: readonly { readonly name: string; readonly exists: boolean }[]): string {
  const names = refused.map(row => row.name);
  const joined = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const them = names.length === 1 ? 'it' : 'them';
  const how = refused.every(row => row.exists)
    ? `tick Replace and type ${them} again`
    : refused.some(row => row.exists)
      ? `type ${them} again, ticking Replace where it shows`
      : `type ${them} again`;
  return `${saved === 0 ? '' : `${saved} saved. `}${joined} ${names.length === 1 ? 'was' : 'were'} not saved: ${how}.`;
}

function statusLine(
  result: SecretRowResult | undefined,
): { readonly text: string; readonly tone: 'ok' | 'err' | 'muted' } | undefined {
  if (result === undefined) return undefined;
  if (result.status === 'saved') return { text: 'Saved.', tone: 'ok' };
  if (result.status === 'replaced') return { text: 'Replaced.', tone: 'ok' };
  if (result.status === 'not_given') return { text: 'Not given.', tone: 'muted' };
  return { text: `Not saved: ${result.sentence ?? 'it was refused'}`, tone: 'err' };
}

function SecretRowView({
  row,
  fact,
  result,
  ticked,
  off,
  nodes,
  onFilled,
  onTick,
}: {
  readonly row: SecretRowOf;
  readonly fact: Fact | undefined;
  readonly result: SecretRowResult | undefined;
  readonly ticked: boolean;
  readonly off: boolean;
  readonly nodes: React.RefObject<Map<string, HTMLInputElement>>;
  readonly onFilled: (has: boolean) => void;
  readonly onTick: (on: boolean) => void;
}) {
  const locked = result?.status === 'saved' || result?.status === 'replaced';
  const status = statusLine(result);
  const exists = fact?.exists === true;
  // One page can hold this card twice (the list and its open dialog): the ids are per copy, never per row alone.
  const id = `${useId()}-secret-row-${row.id}`;
  return (
    <li
      className="flex min-w-0 flex-col gap-2 rounded-panel border border-border-strong bg-surface-2 p-panel"
      data-input-row={row.id}
      data-input-row-kind="secret"
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className="m-0 break-all font-mono text-ui font-semibold text-fg" htmlFor={id}>
          {fact?.name ?? row.name}
        </label>
        {exists ? (
          <span className="rounded-panel border border-warn px-2 text-meta text-warn" data-input-row-replaces="">
            Replaces the one you have
          </span>
        ) : (
          <span className="rounded-panel border border-border px-2 text-meta text-muted" data-input-row-new="">
            New
          </span>
        )}
      </div>
      <blockquote className="m-0 border-l-2 border-border-strong pl-2 text-meta text-muted">
        <span className="sr-only">The ferret says: </span>“{row.why}”
      </blockquote>
      <p className={`m-0 text-meta ${fact?.scope === undefined ? 'text-warn' : 'text-muted'}`}>{scopeNote(fact)}</p>
      {fact?.hides === true ? <p className="m-0 text-meta text-muted">{HIDES_NOTE}</p> : null}
      {locked ? null : (
        <>
          <input
            aria-describedby={`${id}-note`}
            autoComplete="off"
            autoCapitalize="off"
            className="min-h-[44px] w-full min-w-0 rounded-panel border border-border-strong bg-surface px-2 font-mono text-ui text-fg"
            data-input-field={row.id}
            disabled={off}
            id={id}
            onChange={event => onFilled(event.currentTarget.value !== '')}
            ref={node => {
              if (node === null) nodes.current?.delete(row.id);
              else nodes.current?.set(row.id, node);
            }}
            spellCheck={false}
            type="password"
          />
          <p className="m-0 text-meta text-muted" id={`${id}-note`}>
            {ANY_SITE_NOTE}
          </p>
          {exists ? (
            <label className="flex min-h-[44px] items-center gap-2 text-ui text-fg">
              <input
                checked={ticked}
                data-input-row-tick={row.id}
                onChange={event => onTick(event.currentTarget.checked)}
                type="checkbox"
              />
              Replace it
            </label>
          ) : null}
        </>
      )}
      {status === undefined ? null : (
        <p
          className={`m-0 text-meta ${status.tone === 'ok' ? 'text-ok' : status.tone === 'err' ? 'text-err' : 'text-muted'}`}
          data-input-row-status={result?.status}
          role={status.tone === 'err' ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      )}
    </li>
  );
}

function OrdinaryRowView({
  row,
  value,
  off,
  onAnswer,
}: {
  readonly row: Exclude<SecretRow, { readonly kind: 'secret' }>;
  readonly value: string;
  readonly off: boolean;
  readonly onAnswer: (text: string) => void;
}) {
  const id = `${useId()}-ordinary-row-${row.id}`;
  return (
    <li
      className="flex min-w-0 flex-col gap-2 rounded-panel border border-border bg-surface p-panel"
      data-input-row={row.id}
      data-input-row-kind="ordinary"
    >
      <span className="text-ui font-semibold text-fg" id={`${id}-label`}>
        {row.label}
      </span>
      <span className="text-meta text-muted" data-input-row-reads="">
        {READS_TAG}
      </span>
      {row.kind === 'text' ? (
        <>
          <input
            aria-labelledby={`${id}-label`}
            className="min-h-[44px] w-full min-w-0 rounded-panel border border-border-strong bg-surface px-2 text-ui text-fg"
            disabled={off}
            maxLength={500}
            onChange={event => onAnswer(event.currentTarget.value)}
            type="text"
            value={value}
          />
          {ASKS_FOR_A_SECRET.test(row.label) ? (
            <span className="text-meta text-muted" data-input-row-help="">
              {SECRET_HELP}
            </span>
          ) : null}
        </>
      ) : (
        <div aria-labelledby={`${id}-label`} className="flex flex-wrap gap-2" role="radiogroup">
          {(row.kind === 'yesno' ? ['No', 'Yes'] : row.options).map(option => (
            <Button
              aria-checked={value === option}
              className="min-h-[44px]"
              disabled={off}
              key={option}
              onClick={() => onAnswer(value === option ? '' : option)}
              role="radio"
              type="button"
              variant={value === option ? 'primary' : undefined}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}
