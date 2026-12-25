import { OwnerReveal } from '@ferretry/app/ui';
/**
 * Managing this daemon's secrets from a browser.
 *
 * Rows show names and instants only. The governed owner may reveal one scoped value with a fresh passkey,
 * through its own no-store route and 30-second sheet. Ordinary reads and all ferret reads remain masked.
 *
 * THE VALUE IS HELD ONLY IN THE UNCONTROLLED FIELD, read through a ref when Save is pressed. It is never a `value` prop:
 * React copies a controlled value into the input's `value` attribute, where outerHTML and DOM snapshots show it. React
 * state holds only how many characters are typed (enough to enable Save and say "too short"), never the characters.
 * The field is emptied the moment Save is pressed (not when the daemon answers), when the page is hidden and when the
 * card goes away. A refused save therefore asks for it again.
 *
 * THE HONEST SENTENCE IS ON THE SCREEN, not only in a document nobody opens. "Agents cannot see these" would be false;
 * the true statement is that agents USE them without holding one, and that this is not a defence against an agent
 * deliberately trying to leak one.
 */
import './vault.css';
import { useReportUnsaved } from '@ferretry/app';
import { ActionButton, Button, Dialog } from '@ferretry/app/ui';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  keyOfRow,
  MACHINE_TARGET,
  MIN_SECRET_VALUE_LENGTH,
  type PutSecretLimitsBody,
  scopedKey,
  type SecretList,
  SecretNameSchema,
  type SecretSummary,
} from '../../../contract/index.ts';
import { AlertTriangle, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2 } from '../../shell.tsx';
import { limitsSummary, SecretLimitsDialog } from './secret-limits.tsx';
import {
  EVERY_TERMINAL_LABEL,
  EVERY_TERMINAL_PAUSED,
  EVERY_TERMINAL_WARNING,
  SECRET_LIMIT,
  SECRET_MASK,
  SECRET_PROMISE,
  SECRET_REVEAL_NOTE,
} from './secrets-api.ts';

export interface SecretsCardProps {
  readonly list: SecretList;
  readonly onReveal?: (secret: SecretSummary) => Promise<string>;
  readonly busy?: string | null;
  readonly error?: string | null;
  readonly onPut: (name: string, value: string) => void | Promise<void>;
  /** `key` is the machine name or a scoped key: the row's own, so a project's value is never mistaken for the machine's. */
  readonly onRemove: (key: string) => void | Promise<void>;
  readonly onKeep: (key: string) => void | Promise<void>;
  /** Marks or unmarks one MACHINE secret "In every terminal" (a project's or a ferret's row offers no switch). */
  readonly onEveryTerminal: (name: string, on: boolean) => void | Promise<void>;
  /** Saves the limits of the ONE secret a row is, by its stored key; absent where there is nothing to edit them with. */
  readonly onLimits?: (key: string, body: PutSecretLimitsBody) => Promise<void>;
}

/** The row's own key: the plain name for the machine, `project:<id>:NAME` or `ferret:<id>:NAME` for the others. */
const rowKey = (secret: SecretSummary): string =>
  scopedKey(
    secret.scope === undefined || secret.scopeId === undefined
      ? MACHINE_TARGET
      : { scope: secret.scope, id: secret.scopeId },
    secret.name,
  );

/** Which layer a row is on, short enough for a phone: "Machine", "Project 1111aaaa", "Ferret mx12ab". */
function layerLabel(secret: SecretSummary): string {
  if (secret.scope === undefined || secret.scopeId === undefined) return 'Machine';
  return `${secret.scope === 'project' ? 'Project' : 'Ferret'} ${secret.scopeId.slice(0, 8)}`;
}

/** "Project value hides the machine value." — the wider values a narrower one stands in front of. */
function hidesNote(secret: SecretSummary): string | undefined {
  if (secret.hides === undefined || secret.hides.length === 0 || secret.scope === undefined) return undefined;
  return `${secret.scope === 'project' ? 'Project' : 'Ferret'} value hides the ${secret.hides.join(' and ')} value.`;
}

/** Why a draft cannot be saved yet, or nothing. Kept beside the form so the button's disabled state and the message a
 *  person reads can never disagree. */
function secretDraftProblem(name: string, valueLength: number, held: readonly string[]): string | undefined {
  const trimmed = name.trim();
  if (trimmed === '' || valueLength === 0) return undefined;
  if (!SecretNameSchema.safeParse(trimmed).success)
    return 'A name is uppercase letters, digits and underscores — it becomes an environment variable.';
  if (valueLength < MIN_SECRET_VALUE_LENGTH)
    return `At least ${MIN_SECRET_VALUE_LENGTH} characters. A shorter value cannot be masked out of output safely.`;
  return held.includes(trimmed) ? `${trimmed} already exists — saving replaces it.` : undefined;
}

/** What the daemon said when a write was refused. */
function WriteFailure({ error }: { readonly error: string | null }) {
  if (error === null) return null;
  return (
    <p role="alert" className="m-0 text-ui text-err">
      {error}
    </p>
  );
}

export function SecretsCard({
  list,
  busy = null,
  error = null,
  onPut,
  onRemove,
  onKeep,
  onEveryTerminal,
  onLimits,
  onReveal,
}: SecretsCardProps) {
  const nameId = useId();
  const valueId = useId();
  const [name, setName] = useState('');
  // The field itself holds the value; this is only how much of it is typed, never what it says.
  const valueField = useRef<HTMLInputElement>(null);
  const [valueLength, setValueLength] = useState(0);
  // Leaving the page asks before typed words are lost. Only THAT something is typed is told, never what.
  useReportUnsaved(name !== '' || valueLength > 0);
  // Saving here writes the machine's value, so only the machine's names are ones it replaces.
  const held = list.secrets.filter(secret => secret.scope === undefined).map(secret => secret.name);
  const problem = secretDraftProblem(name, valueLength, held);
  const ready =
    name.trim() !== '' &&
    valueLength >= MIN_SECRET_VALUE_LENGTH &&
    SecretNameSchema.safeParse(name.trim()).success &&
    busy === null;
  const unresolved = list.references.filter(reference => !reference.resolved);
  // Delete asks first: this is the name being asked about, never its value (there is no value here to show).
  const [asking, setAsking] = useState<SecretSummary | null>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const [limiting, setLimiting] = useState<SecretSummary | null>(null);
  // A row's limits are its OWN: found by the stored key, so a project's value never shows the machine value's limits.
  const limitsOf = (secret: SecretSummary) => list.limits?.find(entry => keyOfRow(entry) === rowKey(secret));
  const usesWords = `\${secret:${asking?.name ?? ''}}`;
  const usedBy =
    asking === null || asking.scope !== undefined
      ? []
      : list.references.filter(reference => reference.name === asking.name);
  // The dialog lands on its own panel; the safe answer is the one under the cursor.
  useEffect(() => {
    if (asking !== null) keepButton.current?.focus();
  }, [asking]);

  /** Empties the field itself and what is known about it. */
  const clearValue = (): void => {
    if (valueField.current !== null) valueField.current.value = '';
    setValueLength(0);
  };

  // A page sent to the background drops what was typed: nobody is watching it.
  useEffect(() => {
    const hide = (): void => {
      if (document.visibilityState !== 'hidden') return;
      if (valueField.current !== null) valueField.current.value = '';
      setValueLength(0);
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const sending = valueField.current?.value ?? '';
    // The value leaves the field now, not when the daemon answers.
    clearValue();
    void Promise.resolve(onPut(name.trim(), sending)).then(() => setName(''));
  };

  return (
    <section
      className="fy-vault kt-panel kt-panel--flat flex flex-col gap-3 py-panel"
      aria-label="Secrets"
      data-testid="secrets-card"
    >
      <div className="flex flex-wrap items-center gap-2">
        {/* The tab's title ("Secrets") is the Settings shell's one heading for this panel; the card draws none of its own. */}
        <KeyRound size={16} className="text-accent" aria-hidden="true" />
        <span className="rounded-control bg-surface-2 px-2 py-0.5 text-meta font-medium text-faint">
          list shows no values
        </span>
      </div>

      <p className="m-0 text-cell leading-base text-muted">{SECRET_PROMISE}</p>
      {onReveal === undefined ? null : (
        <p className="m-0 text-cell leading-base text-muted" data-testid="secrets-reveal-note">
          {SECRET_REVEAL_NOTE}
        </p>
      )}
      <p className="m-0 text-meta leading-base text-faint">{SECRET_LIMIT}</p>

      {list.marksProblem !== undefined && (
        <p role="alert" className="m-0 rounded-control bg-warn-bg px-3 py-2 text-cell leading-base text-fg">
          {list.marksProblem}
        </p>
      )}

      {list.health === 'damaged' ? (
        <div role="alert" className="flex gap-2 rounded-control bg-warn-bg px-3 py-2" data-testid="secrets-damaged">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
          <div className="min-w-0">
            <p className="m-0 text-ui font-semibold text-fg">This daemon cannot read its secret store</p>
            <p className="m-0 mt-1 text-cell leading-base text-muted">{list.diagnosis}</p>
            <p className="m-0 mt-1 text-meta leading-base text-warn">
              It is not empty. Do not set these again until it is readable, or you will write over entries that are
              still there.
            </p>
          </div>
        </div>
      ) : list.secrets.length === 0 ? (
        <p className="m-0 text-ui text-faint" data-testid="secrets-empty">
          No secrets on this daemon yet.
        </p>
      ) : (
        <ul className="m-0 list-none p-0 [&>li+li]:border-t [&>li+li]:border-border" aria-label="Stored secrets">
          {list.secrets.map(secret => (
            <li
              key={rowKey(secret)}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
              data-secret={secret.name}
              data-secret-scope={secret.scope ?? 'machine'}
            >
              <span className="mono min-w-0 truncate text-ui font-medium text-fg">{secret.name}</span>
              <span className="rounded-control bg-surface-2 px-2 py-0.5 text-meta font-medium text-faint">
                {layerLabel(secret)}
                {secret.kept === true ? ' · kept' : ''}
              </span>
              {/* Not a placeholder for a value this browser holds — it holds none. */}
              <span
                data-secret-mask=""
                title="the list never shows the value"
                className="mono text-ui tracking-widest text-faint"
              >
                {SECRET_MASK}
              </span>
              <span className="text-meta text-faint">
                {secret.updatedAt === secret.createdAt ? 'set' : 'changed'} {secret.updatedAt.slice(0, 10)}
              </span>
              {limitsSummary(limitsOf(secret)) !== undefined && (
                <span className="basis-full text-meta text-muted" data-secret-limits-summary="">
                  {limitsSummary(limitsOf(secret))}
                  {(limitsOf(secret)?.held ?? []).length > 0 && ' (a widening waits for the owner)'}
                </span>
              )}
              <span className="ml-auto flex max-w-full flex-wrap gap-2">
                {onReveal === undefined ? null : (
                  <OwnerReveal
                    key={rowKey(secret)}
                    title={secret.name}
                    context={secret.scope === undefined ? 'Machine' : `${secret.scope} ${secret.scopeId}`}
                    reveal={() => onReveal(secret)}
                  />
                )}
                {onLimits !== undefined && (
                  <button
                    type="button"
                    className="kt-btn min-h-[44px]"
                    disabled={busy !== null}
                    onClick={() => setLimiting(secret)}
                    aria-label={`Limits for ${secret.name}${secret.scope === undefined ? '' : ` (${layerLabel(secret)})`}`}
                  >
                    <ShieldCheck size={14} aria-hidden="true" /> Limits
                  </button>
                )}
                {secret.scope === undefined && (
                  <button
                    type="button"
                    className="kt-btn min-h-[44px]"
                    disabled={busy !== null}
                    onClick={() => setName(secret.name)}
                    aria-label={`Replace ${secret.name}`}
                  >
                    <RefreshCw size={14} aria-hidden="true" /> Replace
                  </button>
                )}
                {secret.scope === 'ferret' && secret.kept !== true && (
                  <ActionButton
                    className="min-h-[44px]"
                    busyLabel="Keeping…"
                    disabled={busy !== null}
                    onAction={async () => await onKeep(rowKey(secret))}
                    aria-label={`Keep ${secret.name} after the ferret ends`}
                    title="A ferret's secret ends with the ferret unless you keep it"
                  >
                    Keep
                  </ActionButton>
                )}
                <button
                  type="button"
                  className="kt-btn min-h-[44px]"
                  data-variant="danger"
                  disabled={busy !== null}
                  onClick={() => setAsking(secret)}
                  aria-label={`Delete ${secret.name}${secret.scope === undefined ? '' : ` (${layerLabel(secret)})`}`}
                >
                  <Trash2 size={14} aria-hidden="true" /> Delete
                </button>
              </span>
              {/* The warning is beside the switch whether it is on or off: the owner reads it BEFORE turning one on. */}
              {/* It marks a MACHINE secret only: a project's or a ferret's row has no switch. */}
              {secret.scope === undefined && (
                <label className="flex min-h-[44px] basis-full cursor-pointer items-start gap-2 text-cell text-fg">
                  <input
                    type="checkbox"
                    className="mt-3 size-4 shrink-0 accent-[var(--color-accent)]"
                    checked={secret.everyTerminal === true}
                    disabled={busy !== null}
                    data-every-terminal={secret.name}
                    onChange={event => void onEveryTerminal(secret.name, event.target.checked)}
                  />
                  <span className="flex min-w-0 flex-col py-2.5">
                    <span className="font-medium">
                      {EVERY_TERMINAL_LABEL}
                      {secret.everyTerminalPaused === true && (
                        <span className="ml-2 text-meta font-normal text-warn" data-every-terminal-paused={secret.name}>
                          {EVERY_TERMINAL_PAUSED}
                        </span>
                      )}
                    </span>
                    <span
                      className={`text-meta leading-base ${secret.everyTerminal === true ? 'text-warn' : 'text-faint'}`}
                    >
                      {EVERY_TERMINAL_WARNING}
                    </span>
                  </span>
                </label>
              )}
              {hidesNote(secret) !== undefined && (
                <span className="basis-full text-meta text-muted" data-secret-hides="">
                  {hidesNote(secret)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {unresolved.length > 0 && (
        <div className="rounded-control bg-warn-bg px-3 py-2" data-testid="secrets-unresolved">
          <p className="m-0 text-ui font-semibold text-fg">Configuration names a secret this daemon does not hold</p>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {unresolved.map(reference => (
              <li key={`${reference.name}:${reference.origin}`} className="text-meta text-muted">
                <span className="mono font-medium text-warn">{reference.name}</span> ← {reference.origin}
              </li>
            ))}
          </ul>
          <p className="m-0 mt-1 text-meta leading-base text-muted">
            Anything that uses one of these is refused rather than run with a blank value.
          </p>
        </div>
      )}

      {onLimits !== undefined && (
        <SecretLimitsDialog
          name={
            limiting === null
              ? null
              : `${limiting.name}${limiting.scope === undefined ? '' : ` (${layerLabel(limiting)})`}`
          }
          limits={limiting === null ? undefined : limitsOf(limiting)}
          onClose={() => setLimiting(null)}
          onSave={body => (limiting === null ? Promise.resolve() : onLimits(rowKey(limiting), body))}
        />
      )}

      <Dialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={`Delete ${asking?.name ?? ''}${asking?.scope === undefined ? '' : ` (${layerLabel(asking)})`}?`}
        width="28rem"
        footer={
          <>
            <Button
              type="button"
              variant="primary"
              className="min-h-[44px]"
              ref={keepButton}
              data-secret-delete-cancel=""
              onClick={() => setAsking(null)}
            >
              Cancel
            </Button>
            <ActionButton
              variant="destructive"
              className="min-h-[44px]"
              busyLabel="Deleting…"
              data-secret-delete-confirm=""
              onAction={async () => {
                // The box stays open while the daemon answers, so the spinner and a refusal both show where it was pressed.
                const row = asking;
                if (row !== null) await onRemove(rowKey(row));
                setAsking(null);
              }}
            >
              Delete
            </ActionButton>
          </>
        }
      >
        <div className="flex flex-col gap-2" data-secret-delete-words="">
          <p className="m-0 text-ui text-fg">
            Anything that uses <span className="mono font-medium">{usesWords}</span> stops working. This cannot be
            undone.
          </p>
          {usedBy.length > 0 && (
            <>
              <p className="m-0 text-cell text-muted">Configuration that names it:</p>
              <ul className="m-0 flex list-none flex-col gap-1 p-0" data-secret-delete-used-by="">
                {usedBy.map(reference => (
                  <li key={reference.origin} className="text-meta text-muted">
                    {reference.origin}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </Dialog>

      <WriteFailure error={error} />

      <form
        className="flex min-w-0 flex-col gap-2 border-t border-border pt-4"
        onSubmit={submit}
        aria-label="Add or replace a secret"
      >
        <div className="fy-vault-fields">
          <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={nameId}>
            Name
            <input
              id={nameId}
              className="kt-input mono min-h-[44px] w-full rounded-control border border-border bg-surface-2 px-2 text-fg"
              value={name}
              placeholder="ANTHROPIC_API_KEY"
              autoComplete="off"
              onChange={event => setName(event.target.value.toUpperCase())}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={valueId}>
            Value
            <input
              id={valueId}
              // `password` so it is not read over a shoulder, and `new-password` so no password manager offers to
              // keep a copy of a credential this browser is only relaying.
              type="password"
              autoComplete="new-password"
              className="kt-input min-h-[44px] w-full rounded-control border border-border bg-surface-2 px-2 text-fg"
              ref={valueField}
              placeholder="paste it here — it is never shown again"
              onChange={event => setValueLength(event.target.value.length)}
            />
          </label>
          <Button
            type="submit"
            className="justify-center"
            variant="primary"
            busy={busy !== null}
            busyLabel="Saving…"
            icon={<Plus size={14} aria-hidden="true" />}
            disabled={!ready}
          >
            Save
          </Button>
        </div>
        {problem !== undefined && (
          <p className={`m-0 text-meta ${problem.includes('replaces') ? 'text-warn' : 'text-err'}`}>{problem}</p>
        )}
      </form>
    </section>
  );
}
