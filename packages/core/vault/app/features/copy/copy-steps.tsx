/**
 * THE PANEL'S SCREENS, one per step: pick a machine, choose what to copy, send and save, and the ends. Each is drawn from plain
 * props, so the page's own tests (and its screenshots) draw each state without a machine. Shared design system only: `kt-` classes,
 * the theme's tokens and `@ferretry/app/ui` parts.
 */
import { Button, ConfirmToSee } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { CopyIncompleteFacts, SecretImportResult } from '../../../contract/index.ts';
import {
  type AccountChoice,
  accountsAllTicked,
  type Presence,
  type SecretChoice,
  secretsAllTicked,
  seedsOffered,
  type Ticks,
  visibleAccounts,
  visibleSecrets,
} from './copy-choices.ts';
import type { CopyMachine } from './copy-machines.ts';
import type { ReadBack, RunState } from './copy-run.ts';
import {
  ACCOUNTS_CAN_NOT_LIST,
  ALREADY_THERE,
  arriveAskFirst,
  MACHINE_HELP,
  NO_MACHINE_TITLE,
  NO_OTHER_MACHINE,
  NOT_KNOWN_THERE,
  PAIR_A_MACHINE,
  PROMPT_SHOWS_OTHER,
  PROMPT_SHOWS_THIS,
  SAVED_AS,
  SHOW_ALL,
  SEEDS_TICK,
  SAVE_NOTE,
  KEEP_OPEN,
  SEEDS_WHY,
  SEND_NOTE,
  SENT_NOTE,
  sendTitle,
  stepsLine,
  TRY_AGAIN_TRUE,
  whatGoesWhere,
} from './copy-words.ts';

/** The step's heading takes focus when the step appears, so a keyboard and a screen reader land on what changed. */
function StepHeading({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h3
      className="m-0 text-row font-semibold text-fg"
      data-copy-heading=""
      ref={ref}
      style={{ outline: 'none' }}
      tabIndex={-1}
    >
      {children}
    </h3>
  );
}

/** Said aloud when it appears (a result, a cancelled prompt): the person is looking at a button, not at this line. */
function Announce({ children, tone = 'plain' }: { readonly children: ReactNode; readonly tone?: 'plain' | 'bad' }) {
  return (
    <p
      aria-live="polite"
      className={`m-0 text-cell leading-base ${tone === 'bad' ? 'text-err' : 'text-fg'}`}
      data-copy-notice=""
      role="status"
    >
      {children}
    </p>
  );
}

// ─── (a) pick the machine ───────────────────────────────────────────────────────────────────────────────

export function MachineStep({
  machines,
  onPick,
  onUnlock,
}: {
  readonly machines: readonly CopyMachine[];
  readonly onPick: (daemon: string) => void;
  readonly onUnlock: (daemon: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="machine">
      <StepHeading>{machines.length === 0 ? NO_MACHINE_TITLE : 'Pick a machine'}</StepHeading>
      {machines.length === 0 ? (
        <div className="flex flex-col gap-2" data-copy-no-machine="">
          <p className="m-0 text-cell leading-base text-muted">{NO_OTHER_MACHINE}</p>
          <a className="kt-btn min-h-[44px] self-start" data-variant="primary" href="/pair">
            {PAIR_A_MACHINE}
          </a>
        </div>
      ) : (
        <>
          <p className="m-0 text-cell leading-base text-muted">{MACHINE_HELP}</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Paired machines">
            {machines.map(machine => (
              <li
                className="flex min-w-0 flex-wrap items-center gap-2"
                data-copy-machine={machine.daemon}
                key={machine.daemon}
              >
                <button
                  aria-describedby={machine.state.kind === 'ready' ? undefined : `why-${machine.daemon}`}
                  className="kt-btn min-h-[44px] min-w-0 flex-1 justify-start gap-2 text-left"
                  disabled={machine.state.kind !== 'ready'}
                  onClick={() => onPick(machine.daemon)}
                  type="button"
                >
                  <span className="min-w-0 truncate font-medium">{machine.name}</span>
                </button>
                {machine.state.kind === 'ready' ? null : (
                  <span className="min-w-0 text-meta text-muted" data-copy-machine-why="" id={`why-${machine.daemon}`}>
                    {machine.state.why}
                  </span>
                )}
                {machine.state.kind === 'locked' ? (
                  <Button
                    aria-label={`Unlock ${machine.name}`}
                    className="min-h-[44px] shrink-0"
                    onClick={() => onUnlock(machine.daemon)}
                    type="button"
                  >
                    Unlock
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

// ─── (b) tick what to copy ──────────────────────────────────────────────────────────────────────────────

const PRESENCE_WORDS: Record<Presence, string | undefined> = {
  there: ALREADY_THERE,
  'not-there': undefined,
  unknown: NOT_KNOWN_THERE,
};

function Row({
  checked,
  disabled,
  onChange,
  label,
  mono,
  note,
  attr,
}: {
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (on: boolean) => void;
  readonly label: string;
  readonly mono?: boolean;
  readonly note?: string | undefined;
  readonly attr: string;
}) {
  return (
    <li className="flex min-w-0 flex-col" data-copy-row={attr}>
      <label className={`flex min-h-[44px] min-w-0 items-start gap-2 ${disabled === true ? '' : 'cursor-pointer'}`}>
        <input
          checked={checked}
          className="mt-3.5 size-4 shrink-0 accent-[var(--color-accent)] disabled:opacity-50"
          disabled={disabled === true}
          onChange={event => onChange(event.target.checked)}
          type="checkbox"
        />
        <span className="flex min-w-0 flex-col py-2.5">
          <span className={`min-w-0 break-words text-ui font-medium text-fg ${mono === true ? 'mono' : ''}`}>
            {label}
          </span>
          {note === undefined ? null : <span className="text-meta leading-base text-muted">{note}</span>}
        </span>
      </label>
    </li>
  );
}

function Section({
  title,
  count,
  all,
  onAll,
  canAll,
  children,
  attr,
}: {
  readonly title: string;
  readonly count: number;
  readonly all: boolean;
  readonly onAll: () => void;
  readonly canAll: boolean;
  readonly children: ReactNode;
  readonly attr: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1" data-copy-section={attr}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="m-0 text-ui font-semibold text-fg" id={id}>
          {title} <span className="font-normal text-muted">{count}</span>
        </h4>
        <label className={`flex min-h-[44px] items-center gap-2 text-cell ${canAll ? 'cursor-pointer' : 'text-muted'}`}>
          <input
            checked={all}
            className="size-4 accent-[var(--color-accent)]"
            disabled={!canAll}
            onChange={onAll}
            type="checkbox"
          />
          Select all
        </label>
      </div>
      <ul className="m-0 list-none p-0 [&>li+li]:border-t [&>li+li]:border-border">{children}</ul>
    </section>
  );
}

export type AccountsLoad =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'stepUp' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly rows: readonly AccountChoice[] };

export function ChooseStep({
  machineName,
  secrets,
  accounts,
  ticks,
  onTicks,
  tickSecret,
  tickAccount,
  selectSecrets,
  selectAccounts,
  onConfirmAccounts,
  problem,
}: {
  readonly machineName: string;
  readonly secrets: readonly SecretChoice[];
  readonly accounts: AccountsLoad;
  readonly ticks: Ticks;
  readonly onTicks: (next: Ticks) => void;
  readonly tickSecret: (name: string, on: boolean) => void;
  readonly tickAccount: (id: string, on: boolean) => void;
  readonly selectSecrets: (shown: readonly SecretChoice[]) => void;
  readonly selectAccounts: (shown: readonly AccountChoice[]) => void;
  readonly onConfirmAccounts: () => void;
  readonly problem?: string | undefined;
}) {
  const search = useId();
  const shownSecrets = visibleSecrets(secrets, ticks.query);
  const accountRows = accounts.kind === 'ready' ? accounts.rows : [];
  const shownAccounts = visibleAccounts(accountRows, ticks.query);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="choose">
      <StepHeading>Choose what to copy</StepHeading>
      <p className="m-0 text-cell leading-base text-muted">To {machineName}.</p>
      <label className="sr-only" htmlFor={search}>
        Search
      </label>
      <input
        autoComplete="off"
        className="kt-input min-h-[44px] w-full rounded-control border border-border bg-surface-2 px-2 text-fg"
        id={search}
        onChange={event => onTicks({ ...ticks, query: event.target.value })}
        placeholder="Search"
        type="search"
        value={ticks.query}
      />
      <Section
        all={secretsAllTicked(shownSecrets, ticks)}
        attr="secrets"
        canAll={shownSecrets.some(row => row.blocked === undefined && row.presence !== 'there')}
        count={secrets.length}
        onAll={() => selectSecrets(shownSecrets)}
        title="Secrets"
      >
        {shownSecrets.length === 0 ? (
          <li className="py-2 text-cell text-muted">
            {secrets.length === 0 ? 'No secrets on this machine.' : 'Nothing matches.'}
          </li>
        ) : (
          shownSecrets.map(row => (
            <Row
              attr={row.name}
              checked={ticks.secrets.has(row.name)}
              disabled={row.blocked !== undefined}
              key={row.name}
              label={row.name}
              mono
              note={row.blocked ?? PRESENCE_WORDS[row.presence]}
              onChange={on => tickSecret(row.name, on)}
            />
          ))
        )}
      </Section>
      {accounts.kind === 'none' ? null : accounts.kind === 'ready' ? (
        <Section
          all={accountsAllTicked(shownAccounts, ticks)}
          attr="accounts"
          canAll={shownAccounts.some(row => row.blocked === undefined)}
          count={accountRows.length}
          onAll={() => selectAccounts(shownAccounts)}
          title="Accounts"
        >
          {shownAccounts.length === 0 ? (
            <li className="py-2 text-cell text-muted">
              {accountRows.length === 0 ? 'No accounts on this machine.' : 'Nothing matches.'}
            </li>
          ) : (
            shownAccounts.map(row => (
              <Row
                attr={row.id}
                checked={ticks.accounts.has(row.id)}
                disabled={row.blocked !== undefined}
                key={row.id}
                label={row.title}
                note={row.blocked}
                onChange={on => tickAccount(row.id, on)}
              />
            ))
          )}
        </Section>
      ) : (
        <section className="flex flex-col gap-2" data-copy-section="accounts">
          <h4 className="m-0 text-ui font-semibold text-fg">Accounts</h4>
          {accounts.kind === 'loading' ? (
            <p className="m-0 text-cell text-muted">Reading the accounts…</p>
          ) : accounts.kind === 'stepUp' ? (
            <ConfirmToSee
              line="This machine wants your passkey before it lists its accounts."
              onConfirm={onConfirmAccounts}
            />
          ) : (
            <p className="m-0 text-cell text-muted" role="status">
              {ACCOUNTS_CAN_NOT_LIST}
            </p>
          )}
        </section>
      )}
      {accounts.kind === 'ready' && seedsOffered(accounts.rows, ticks) ? (
        <label className="flex min-h-[44px] cursor-pointer items-start gap-2" data-copy-seeds="">
          <input
            checked={ticks.seeds}
            className="mt-3.5 size-4 shrink-0 accent-[var(--color-accent)]"
            onChange={event => onTicks({ ...ticks, seeds: event.target.checked })}
            type="checkbox"
          />
          <span className="flex min-w-0 flex-col py-2.5">
            <span className="text-ui font-medium text-fg">{SEEDS_TICK}</span>
            <span className="text-meta leading-base text-muted">{SEEDS_WHY}</span>
          </span>
        </label>
      ) : null}
      {problem === undefined ? null : (
        <p className="m-0 text-cell text-muted" role="status">
          {problem}
        </p>
      )}
    </div>
  );
}

// ─── (c) send and save ──────────────────────────────────────────────────────────────────────────────────

/** What a passkey prompt shows, kept in the details so the person can compare it. Only a copy with accounts has one to show. */
function Fingerprint({ id, line }: { readonly id: string; readonly line: string }) {
  return (
    <details className="text-cell text-muted" data-copy-fingerprint="">
      <summary className="min-h-[44px] cursor-pointer py-2.5">Details</summary>
      <p className="m-0 break-all">
        {line} <span className="mono">{id}</span>
      </p>
    </details>
  );
}

export function SendStep({
  machineName,
  machineId,
  hereId,
  secrets,
  accounts,
  seeds,
  state,
  onSend,
  onSave,
}: {
  readonly machineName: string;
  /** The picked machine's id: the first prompt of a copy with accounts shows it. Kept in the details, never in the sentence. */
  readonly machineId: string;
  /** THIS machine's id: the second prompt of a copy with accounts shows it. */
  readonly hereId: string;
  readonly secrets: number;
  readonly accounts: number;
  readonly seeds: boolean;
  readonly state: RunState;
  readonly onSend: () => void;
  readonly onSave: () => void;
}) {
  const sealed = state.phase === 'sealed' || state.phase === 'saving';
  const notice = state.phase === 'ready' || state.phase === 'sealed' ? state.notice : undefined;
  const until =
    state.phase === 'ready' || state.phase === 'sealed' || state.phase === 'saving' ? state.openUntil : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-copy-step="send">
      <StepHeading>{sendTitle(accounts)}</StepHeading>
      <p className="m-0 text-ui leading-base text-fg" data-copy-sentence="">
        {whatGoesWhere(secrets, accounts, machineName)}
        {accounts > 0 ? (seeds ? ' 2FA codes go too.' : ' 2FA codes stay behind.') : ''}
      </p>
      {until === undefined ? null : (
        <p className="m-0 text-cell text-muted" data-copy-until="">
          Ready until {new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
        </p>
      )}
      <p className="m-0 text-ui leading-base text-fg" data-copy-steps="">
        {stepsLine(accounts, machineName)}
      </p>
      {accounts > 0 ? <p className="m-0 text-cell leading-base text-muted">{arriveAskFirst(machineName)}</p> : null}
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        <li className="flex flex-col gap-1" data-copy-press="1">
          {sealed ? (
            <p className="m-0 flex min-h-[44px] items-center gap-2 text-ui font-medium text-fg" data-copy-sent="">
              <span aria-hidden="true" className="text-ok">
                ✓
              </span>
              1. Sent
            </p>
          ) : (
            <Button
              busy={state.phase === 'sending'}
              busyLabel="Sending…"
              className="min-h-[44px] justify-center"
              disabled={state.phase !== 'ready' && state.phase !== 'sending'}
              onClick={onSend}
              type="button"
              variant="primary"
            >
              1. Send from this machine
            </Button>
          )}
          <span className="text-cell leading-base text-muted">
            {sealed ? SENT_NOTE(machineName) : SEND_NOTE(machineName)}
          </span>
          {accounts > 0 && !sealed ? <Fingerprint id={machineId} line={PROMPT_SHOWS_OTHER(machineName)} /> : null}
        </li>
        <li className="flex flex-col gap-1" data-copy-press="2">
          <Button
            busy={state.phase === 'saving'}
            busyLabel="Saving…"
            className="min-h-[44px] justify-center"
            disabled={state.phase !== 'sealed'}
            onClick={onSave}
            type="button"
            variant={state.phase === 'sealed' ? 'primary' : 'secondary'}
          >
            2. Save on {machineName}
          </Button>
          <span className="text-cell leading-base text-muted">
            {state.phase === 'saving' ? KEEP_OPEN : SAVE_NOTE(accounts, machineName)}
          </span>
          {accounts > 0 ? <Fingerprint id={hereId} line={PROMPT_SHOWS_THIS(machineName)} /> : null}
        </li>
      </ol>
      {notice === undefined ? null : <Announce>{notice}</Announce>}
    </div>
  );
}

// ─── the ends ───────────────────────────────────────────────────────────────────────────────────────────

/** Every list of names on the done and part-way steps shows this many, then how many more, and a button for the rest. */
const NAMES_SHOWN = 10;

/**
 * A list of names, at most {@link NAMES_SHOWN} of them and then "and N more" with a "Show all" button: a short list must never
 * look like a complete one. Names only: a title, a handle or a secret's name; never a value.
 */
function NameList({ items }: { readonly items: readonly { readonly text: string; readonly mono?: boolean }[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, NAMES_SHOWN);
  const more = items.length - shown.length;
  // Two entries can read the same (two accounts with one title): the key counts each repeat instead of using the position.
  const seen = new Map<string, number>();
  const keyed = shown.map(one => {
    const count = (seen.get(one.text) ?? 0) + 1;
    seen.set(one.text, count);
    return { ...one, key: `${one.text}#${count}` };
  });
  return (
    <>
      {keyed.map((one, position) => (
        <span key={one.key}>
          {position > 0 ? ', ' : ''}
          <span className={one.mono === true ? 'mono' : undefined}>{one.text}</span>
        </span>
      ))}
      {more > 0 ? ' ' : null}
      {more > 0 ? (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span data-copy-more="">{`and ${more} more`}</span>{' '}
          <Button className="min-h-[44px]" onClick={() => setAll(true)} type="button" variant="quiet">
            {SHOW_ALL}
          </Button>
        </span>
      ) : null}
    </>
  );
}

const asPlain = (list: readonly string[]) => list.map(text => ({ text }));
const asMono = (list: readonly string[]) => list.map(text => ({ text, mono: true }));

/** The handles a result says it saved that are not the handles that were asked for: the other machine named them, so they are said only as "saved as". */
const savedAs = (saved: readonly string[], asked: readonly string[]): readonly string[] =>
  saved.filter(handle => !asked.includes(handle));

function ResultLines({
  result,
  accountsAsked,
  machineName,
  titleOf,
  hasSeed,
  seeds,
}: {
  readonly result: SecretImportResult;
  /** The handles of the accounts that were ticked, on THIS machine. */
  readonly accountsAsked: readonly string[];
  readonly machineName: string;
  readonly titleOf: (id: string) => string;
  readonly hasSeed: (id: string) => boolean;
  readonly seeds: boolean;
}) {
  const filed = result.accounts;
  // The accounts that were copied are the ones asked for minus the ones the other machine already held. The handles in
  // `imported` are THAT machine's: they are never looked up in this machine's list.
  const skippedIds = new Set((filed?.skipped ?? []).map(one => one.id));
  const copied = accountsAsked.filter(id => !skippedIds.has(id));
  const renamed = savedAs(filed?.imported ?? [], accountsAsked);
  // 2FA codes are mentioned only when an account that was copied makes them here.
  const codes = copied.some(hasSeed) ? (seeds ? '2FA codes went too.' : '2FA codes stayed behind.') : '';
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0 text-cell leading-base text-fg" data-copy-result="">
      {result.imported.length > 0 ? (
        <li data-copy-copied="">
          Copied: <NameList items={asMono(result.imported)} />
        </li>
      ) : null}
      {result.kept.length > 0 ? (
        <li data-copy-kept="">
          Kept, already there: <NameList items={asMono(result.kept)} />
        </li>
      ) : null}
      {filed !== undefined && filed.imported.length > 0 ? (
        <li data-copy-accounts="">
          {copied.length === 0 ? (
            'Accounts were saved there.'
          ) : (
            <>
              Accounts copied: <NameList items={asPlain(copied.map(titleOf))} />.
            </>
          )}{' '}
          {codes} {arriveAskFirst(machineName)}
          {renamed.length === 0 ? null : (
            <details className="text-meta text-muted">
              <summary className="min-h-[44px] cursor-pointer py-2.5">Details</summary>
              <p className="m-0">
                <span className="mono">{SAVED_AS(renamed.join(', '))}</span>
              </p>
            </details>
          )}
        </li>
      ) : null}
      {filed !== undefined && filed.skipped.length > 0 ? (
        <li data-copy-skipped="">
          Already there, not copied: <NameList items={asPlain(filed.skipped.map(one => titleOf(one.id)))} />
          <details className="text-meta text-muted">
            <summary className="min-h-[44px] cursor-pointer py-2.5">Details</summary>
            {filed.skipped.slice(0, NAMES_SHOWN).map(one => (
              <p className="m-0" key={one.id}>
                {titleOf(one.id)} is already there as <span className="mono">{one.as}</span>.
              </p>
            ))}
            {filed.skipped.length > NAMES_SHOWN ? (
              <p className="m-0">{`and ${filed.skipped.length - NAMES_SHOWN} more`}</p>
            ) : null}
          </details>
        </li>
      ) : null}
      {result.imported.length === 0 && result.kept.length === 0 && accountsAsked.length === 0 ? (
        <li>Nothing was copied.</li>
      ) : null}
    </ul>
  );
}

export function DoneStep({
  machineName,
  result,
  accountsAsked,
  titleOf,
  hasSeed,
  seeds,
  onClose,
}: {
  readonly machineName: string;
  readonly result: SecretImportResult;
  readonly accountsAsked: readonly string[];
  readonly titleOf: (id: string) => string;
  readonly hasSeed: (id: string) => boolean;
  readonly seeds: boolean;
  readonly onClose: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="done">
      <StepHeading>Copied</StepHeading>
      <p className="m-0 text-cell leading-base text-muted">To {machineName}.</p>
      <div aria-live="polite" role="status">
        <ResultLines
          accountsAsked={accountsAsked}
          hasSeed={hasSeed}
          machineName={machineName}
          result={result}
          seeds={seeds}
          titleOf={titleOf}
        />
      </div>
      <Button className="min-h-[44px] self-start" onClick={onClose} type="button" variant="primary">
        Done
      </Button>
    </div>
  );
}

/** One line of the part-way facts: account titles as a person wrote them, secret names in the secret's own type. */
function FactLine({
  label,
  accounts,
  secrets,
  attr,
}: {
  readonly label: string;
  readonly accounts: readonly string[];
  readonly secrets: readonly string[];
  readonly attr: string;
}) {
  if (accounts.length === 0 && secrets.length === 0) return null;
  return (
    <li data-copy-fact={attr}>
      <span className="font-medium">{label}:</span> <NameList items={[...asPlain(accounts), ...asMono(secrets)]} />
    </li>
  );
}

/** A part-way copy in short lines, from the facts the daemon sent beside its sentence; the sentence alone when it sent none. */
export function PartwayStep({
  machineName,
  says,
  facts,
  accountsAsked,
  titleOf,
  canAgain,
  onSecretsAgain,
  onClose,
}: {
  readonly machineName: string;
  readonly says: string;
  readonly facts: CopyIncompleteFacts | undefined;
  /** The handles of the accounts that were ticked, on THIS machine. */
  readonly accountsAsked: readonly string[];
  readonly titleOf: (id: string) => string;
  readonly canAgain: boolean;
  readonly onSecretsAgain: () => void;
  readonly onClose: () => void;
}) {
  const accountsUnsure = facts !== undefined && facts.accounts.notConfirmed.length > 0;
  // `filed` holds the other machine's handles, so it is never looked up here. The accounts it filed are the ones asked for minus
  // the ones it already held and minus the ones it could not confirm; it filed them only when it says it filed any.
  const copied =
    facts === undefined || facts.accounts.filed.length === 0
      ? []
      : accountsAsked.filter(
          id => !facts.accounts.skipped.some(one => one.id === id) && !facts.accounts.notConfirmed.includes(id),
        );
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="partway">
      <StepHeading>Only partly copied</StepHeading>
      {facts === undefined ? (
        <Announce tone="bad">{says}</Announce>
      ) : (
        <div aria-live="polite" className="flex flex-col gap-2" role="status">
          <p className="m-0 text-cell leading-base text-muted">On {machineName}:</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-cell leading-base text-fg" data-copy-facts="">
            <FactLine accounts={copied.map(titleOf)} attr="copied" label="Copied" secrets={facts.secrets.held} />
            <FactLine
              accounts={facts.accounts.skipped.map(one => titleOf(one.id))}
              attr="there"
              label="Already there"
              secrets={[]}
            />
            <FactLine accounts={[]} attr="not-copied" label="Not copied" secrets={facts.secrets.notHeld} />
            <FactLine
              accounts={facts.accounts.notConfirmed.map(titleOf)}
              attr="not-sure"
              label="Not sure"
              secrets={facts.secrets.notConfirmed}
            />
          </ul>
          {accountsUnsure ? (
            <p className="m-0 text-cell leading-base text-fg" data-copy-fact="look">
              We can’t tell if the accounts arrived. Look at the accounts list on {machineName} first.
            </p>
          ) : null}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {canAgain ? (
          <Button className="min-h-[44px]" onClick={onSecretsAgain} type="button" variant="primary">
            Copy the secrets again
          </Button>
        ) : null}
        <Button className="min-h-[44px]" onClick={onClose} type="button">
          Close
        </Button>
      </div>
    </div>
  );
}

export function UnknownStep({
  machineName,
  asked,
  accountsAsked,
  readBack,
  onCheckAgain,
  onClose,
}: {
  readonly machineName: string;
  readonly asked: readonly string[];
  readonly accountsAsked: readonly string[];
  readonly readBack: ReadBack | undefined;
  readonly onCheckAgain: () => void;
  readonly onClose: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="unknown">
      <StepHeading>We can’t tell yet</StepHeading>
      <Announce>
        The connection dropped before {machineName} answered. The copy may or may not be saved. Nothing is sent again by
        itself.
      </Announce>
      {readBack === undefined ? (
        <p className="m-0 text-cell text-muted">Checking what is on {machineName}…</p>
      ) : (
        <div className="flex flex-col gap-2 text-cell leading-base text-fg" data-copy-readback="">
          <p className="m-0 font-medium">On {machineName} now:</p>
          {asked.length > 0 ? (
            <p className="m-0" data-copy-readback-secrets="">
              {readBack.secrets === undefined ? (
                'Its secrets could not be read.'
              ) : readBack.secrets.length === 0 ? (
                'None of the ticked secrets are there.'
              ) : (
                <>
                  Secrets there: <NameList items={asMono(readBack.secrets)} />.
                </>
              )}
            </p>
          ) : null}
          {accountsAsked.length > 0 ? (
            <p className="m-0" data-copy-readback-accounts="">
              {readBack.accounts === undefined
                ? 'Its accounts could not be read.'
                : (() => {
                    const there = accountsAsked.filter(title => readBack.accounts?.includes(title));
                    return there.length === 0 ? (
                      'Accounts there now: none of the ticked ones.'
                    ) : (
                      <>
                        Accounts there now: <NameList items={asPlain(there)} />.
                      </>
                    );
                  })()}
            </p>
          ) : null}
        </div>
      )}
      <p className="m-0 text-cell leading-base text-muted" data-copy-try-again="">
        {TRY_AGAIN_TRUE(machineName)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-[44px]"
          disabled={readBack === undefined}
          onClick={onCheckAgain}
          type="button"
          variant="primary"
        >
          Check again
        </Button>
        <Button className="min-h-[44px]" onClick={onClose} type="button">
          Close
        </Button>
      </div>
    </div>
  );
}

export function StoppedStep({
  title,
  says,
  onAgain,
  onClose,
}: {
  readonly title: string;
  readonly says: string;
  readonly onAgain: () => void;
  readonly onClose: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="stopped">
      <StepHeading>{title}</StepHeading>
      <Announce tone="bad">{says}</Announce>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-[44px]" onClick={onAgain} type="button" variant="primary">
          Start again
        </Button>
        <Button className="min-h-[44px]" onClick={onClose} type="button">
          Close
        </Button>
      </div>
    </div>
  );
}
