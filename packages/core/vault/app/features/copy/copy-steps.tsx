/**
 * THE PANEL'S SCREENS, one per step: pick a machine, choose what to copy, send and save, and the ends. Each is drawn from plain
 * props, so the page's own tests (and its screenshots) draw each state without a machine. Shared design system only: `kt-` classes,
 * the theme's tokens and `@ferretry/app/ui` parts.
 */
import { Button, ConfirmToSee } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useId, useRef } from 'react';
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
  SEEDS_TICK,
  SAVE_NOTE,
  SEEDS_WHY,
  SEND_NOTE,
  SENT_NOTE,
  sendTitle,
  stepsLine,
  TRY_AGAIN_TRUE,
  whatGoesWhere,
} from './copy-words.ts';

/** The step's heading takes focus when the step appears, so a keyboard and a screen reader land on what changed. */
export function StepHeading({ children }: { readonly children: ReactNode }) {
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
export function Announce({
  children,
  tone = 'plain',
}: {
  readonly children: ReactNode;
  readonly tone?: 'plain' | 'bad';
}) {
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

export function SendStep({
  machineName,
  machineId,
  secrets,
  accounts,
  seeds,
  state,
  onSend,
  onSave,
  onAgain,
}: {
  readonly machineName: string;
  /** The machine's id, which the passkey prompt shows: kept in the details, never in the sentence. */
  readonly machineId: string;
  readonly secrets: number;
  readonly accounts: number;
  readonly seeds: boolean;
  readonly state: RunState;
  readonly onSend: () => void;
  readonly onSave: () => void;
  readonly onAgain: () => void;
}) {
  const sealed = state.phase === 'sealed' || state.phase === 'saving';
  const notice = state.phase === 'ready' || state.phase === 'sealed' ? state.notice : undefined;
  const until =
    state.phase === 'ready' || state.phase === 'sealed' || state.phase === 'saving' ? state.openUntil : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="send">
      <StepHeading>{sendTitle(accounts)}</StepHeading>
      <p className="m-0 text-ui leading-base text-fg" data-copy-sentence="">
        {whatGoesWhere(secrets, accounts, machineName)}
        {accounts > 0 ? (seeds ? ' 2FA codes go too.' : ' 2FA codes stay behind.') : ''}
      </p>
      <details className="text-cell text-muted" data-copy-details="">
        <summary className="min-h-[44px] cursor-pointer py-2.5">Details</summary>
        <p className="m-0 break-all">
          The passkey prompt shows this fingerprint for {machineName}: <span className="mono">{machineId}</span>
        </p>
      </details>
      <p className="m-0 text-ui leading-base text-fg" data-copy-steps="">
        {stepsLine(accounts, machineName)}
      </p>
      {accounts > 0 ? <p className="m-0 text-cell leading-base text-muted">{arriveAskFirst(machineName)}</p> : null}
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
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
          <span className="text-cell leading-base text-muted">{SAVE_NOTE(accounts, machineName)}</span>
        </li>
      </ol>
      {notice === undefined ? null : <Announce>{notice}</Announce>}
      {until === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-copy-until="">
          Ready until {new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
        </p>
      )}
      <button className="kt-btn min-h-[44px] self-start" onClick={onAgain} type="button">
        Start again
      </button>
    </div>
  );
}

// ─── the ends ───────────────────────────────────────────────────────────────────────────────────────────

const names = (list: readonly string[]): string => list.join(', ');

function ResultLines({
  result,
  accountsAsked,
  machineName,
  titleOf,
  seeds,
}: {
  readonly result: SecretImportResult;
  readonly accountsAsked: boolean;
  readonly machineName: string;
  readonly titleOf: (id: string) => string;
  readonly seeds: boolean;
}) {
  const filed = result.accounts;
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0 text-cell leading-base text-fg" data-copy-result="">
      {result.imported.length > 0 ? (
        <li data-copy-copied="">
          Copied: <span className="mono">{names(result.imported)}</span>
        </li>
      ) : null}
      {result.kept.length > 0 ? (
        <li data-copy-kept="">
          Kept, already there: <span className="mono">{names(result.kept)}</span>
        </li>
      ) : null}
      {filed !== undefined && filed.imported.length > 0 ? (
        <li data-copy-accounts="">
          Accounts copied: {names(filed.imported.map(titleOf))}.{' '}
          {seeds ? '2FA codes went too.' : '2FA codes stayed behind.'} {arriveAskFirst(machineName)}
        </li>
      ) : null}
      {filed !== undefined && filed.skipped.length > 0 ? (
        <li data-copy-skipped="">
          Already there, not copied: {names(filed.skipped.map(one => titleOf(one.id)))}
          <details className="text-meta text-muted">
            <summary className="min-h-[44px] cursor-pointer py-2.5">Details</summary>
            {filed.skipped.map(one => (
              <p className="m-0" key={one.id}>
                {titleOf(one.id)} is already there as <span className="mono">{one.as}</span>.
              </p>
            ))}
          </details>
        </li>
      ) : null}
      {result.imported.length === 0 && result.kept.length === 0 && !accountsAsked ? <li>Nothing was copied.</li> : null}
    </ul>
  );
}

export function DoneStep({
  machineName,
  result,
  accountsAsked,
  titleOf,
  seeds,
  onClose,
}: {
  readonly machineName: string;
  readonly result: SecretImportResult;
  readonly accountsAsked: boolean;
  readonly titleOf: (id: string) => string;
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
      <span className="font-medium">{label}:</span> {accounts.length === 0 ? null : <span>{names(accounts)}</span>}
      {accounts.length > 0 && secrets.length > 0 ? ', ' : null}
      {secrets.length === 0 ? null : <span className="mono">{names(secrets)}</span>}
    </li>
  );
}

/** A part-way copy in short lines, from the facts the daemon sent beside its sentence; the sentence alone when it sent none. */
export function PartwayStep({
  machineName,
  says,
  facts,
  titleOf,
  canAgain,
  onSecretsAgain,
  onClose,
}: {
  readonly machineName: string;
  readonly says: string;
  readonly facts: CopyIncompleteFacts | undefined;
  readonly titleOf: (id: string) => string;
  readonly canAgain: boolean;
  readonly onSecretsAgain: () => void;
  readonly onClose: () => void;
}) {
  const accountsUnsure = facts !== undefined && facts.accounts.notConfirmed.length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-step="partway">
      <StepHeading>Only partly copied</StepHeading>
      {facts === undefined ? (
        <Announce tone="bad">{says}</Announce>
      ) : (
        <div aria-live="polite" className="flex flex-col gap-2" role="status">
          <p className="m-0 text-cell leading-base text-muted">On {machineName}:</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-cell leading-base text-fg" data-copy-facts="">
            <FactLine
              accounts={facts.accounts.filed.map(titleOf)}
              attr="copied"
              label="Copied"
              secrets={facts.secrets.held}
            />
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
              {readBack.secrets === undefined
                ? 'Its secrets could not be read.'
                : readBack.secrets.length === 0
                  ? 'None of the ticked secrets are there.'
                  : `Secrets there: ${names(readBack.secrets)}.`}
            </p>
          ) : null}
          {accountsAsked.length > 0 ? (
            <p className="m-0" data-copy-readback-accounts="">
              {readBack.accounts === undefined
                ? 'Its accounts could not be read.'
                : `Accounts there now: ${
                    accountsAsked.filter(title => readBack.accounts?.includes(title)).length === 0
                      ? 'none of the ticked ones'
                      : names(accountsAsked.filter(title => readBack.accounts?.includes(title)))
                  }.`}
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
