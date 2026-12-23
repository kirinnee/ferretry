/**
 * The switch on a login or a runtime that turns it off without deleting it (docs/disabling.md).
 *
 * On → tap to ask for an optional reason and how long, then Switch off. Off → tap to switch it back on,
 * at once: switching on is only ever a loosening back to what was there, and switching off is a
 * tightening, so neither asks "are you sure". A runtime that is off because its LOGIN is off cannot be
 * turned on here — the login owns that block — so its switch is locked and links to the login.
 *
 * Ferrets already running on it are never touched; the form says so, and how to move one.
 */

import type { Disabled } from '../../../../contract/index.ts';
import { Spinner, useBusyAction } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import { cn } from '../../../ui.ts';
import { Button, SelectBox, useNow } from '../../../ui.ts';
import { runtimeActionRefusal } from '../runtimes/runtime-actions-model.ts';
import { followInApp } from './machine-route.ts';
import { type AccountChanges, ChangeApplyPanel } from './apply-change-panel.tsx';
import {
  BLOCKS_STARTS,
  disableChange,
  disabledDetail,
  type DisableTarget,
  enableChange,
  KEEPS_RUNNING,
  offBriefly,
  offHeadline,
  REASON_LIMIT,
  reasonProblem,
  switchOwner,
  UNTIL_CHOICES,
  type UntilChoice,
  untilFor,
} from './disable-model.ts';

export interface DisableSwitchProps {
  readonly target: DisableTarget;
  /** The view's `disabled`, or `undefined` when it is on. */
  readonly disabled: Disabled | undefined;
  /** For a runtime: its login, so a block from the login names it and links to it. */
  readonly login?: { readonly id: string; readonly href: string };
  readonly machineName: string;
  readonly online: boolean;
  readonly changes: AccountChanges;
  /** Called after a change applied, to read the machine again. */
  readonly onChanged: () => unknown;
  /** Supplied in tests. */
  readonly now?: () => number;
  /** What the target is called on screen; its stored name when left out. */
  readonly shown?: string;
  /** In a list row: one line at most (why it is off, or when it comes back); the rest stays on the page and in the form. */
  readonly compact?: boolean;
  /** Class names for the details block. */
  readonly className?: string;
  /** The label beside the switch when no \`children\` lay it out. */
  readonly title?: string;
  /** Lays the switch and its details out; a card puts the switch in its header row. */
  readonly children?: (parts: DisableSwitchParts) => ReactNode;
}

export interface DisableSwitchParts {
  /** The small switch itself: put it in the header row, right-aligned beside the name. */
  readonly toggle: ReactNode;
  /** Everything else, only when there is something to say: the off note, the lock, an error, the form. */
  readonly details: ReactNode;
}

const targetName = (target: DisableTarget): string => (target.kind === 'login' ? target.id : target.name);

/**
 * A small inline switch (a 44px tap target around a compact track — no box, no On/Off word: the switch state
 * is the label). `children` lays the two parts out; without it the switch is a row with `title` and the
 * details under it.
 */
export function DisableSwitch({
  target,
  disabled,
  login,
  machineName,
  online,
  changes,
  onChanged,
  now,
  shown,
  compact = false,
  className,
  title,
  children,
}: DisableSwitchProps) {
  const live = useNow();
  const clock = now ?? (() => live);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [choice, setChoice] = useState<UntilChoice>('forever');
  const [date, setDate] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const name = targetName(target);
  const called = shown ?? name;
  const off = disabled !== undefined;
  const lockedToLogin = off && switchOwner(target, disabled) === 'login';
  const refusal = runtimeActionRefusal(changes.authority);
  const until = untilFor(choice, date, clock());
  const why = reasonProblem(reason);
  const id = `disable-${target.kind}-${name}`;

  const toggle = async (): Promise<void> => {
    changes.clear();
    setFailed(null);
    if (!off) {
      setAsking(current => !current);
      return;
    }
    const result = await changes.apply(enableChange(target));
    if (result.kind !== 'applied') {
      setFailed(result.sentence);
      return;
    }
    await onChanged();
  };

  const submit = async (): Promise<void> => {
    if (until.kind === 'problem' || why !== null) return;
    const result = await changes.apply(disableChange(target, reason, until.until));
    if (result.kind !== 'applied') return;
    setAsking(false);
    setReason('');
    setChoice('forever');
    setDate('');
    await onChanged();
  };

  const switching = useBusyAction(toggle);

  const control = (
    <span
      className="relative z-10 inline-flex shrink-0"
      data-disable-switch={name}
      data-disabled-state={off ? 'off' : 'on'}
    >
      <button
        type="button"
        role="switch"
        aria-checked={!off}
        aria-label={`${called}: ${off ? 'off' : 'on'} for new starts`}
        {...(off ? { 'aria-describedby': `${id}-note` } : {})}
        disabled={!online || lockedToLogin || refusal !== null || switching.pending}
        aria-busy={switching.pending || undefined}
        title={refusal ?? undefined}
        onClick={switching.run}
        className="-my-3 inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control px-1 disabled:cursor-not-allowed disabled:opacity-60"
        data-disable-toggle=""
      >
        <span
          aria-hidden="true"
          className={cn(
            'relative h-5 w-9 shrink-0 rounded-full border transition-colors',
            off ? 'border-border-strong bg-surface-2' : 'border-accent bg-accent',
          )}
        >
          {switching.spinner ? (
            <Spinner size={16} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
          ) : (
            <span
              className={cn(
                'absolute left-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full transition-transform',
                off ? 'translate-x-[2px] bg-muted' : 'translate-x-[18px] bg-accent-fg',
              )}
            />
          )}
        </span>
        {/* The state in words beside the track: a switch with no word is a bare shape. */}
        <span className="ml-2 min-w-[1.75rem] text-left text-meta font-semibold text-fg" data-switch-word="">
          {off ? 'Off' : 'On'}
        </span>
      </button>
    </span>
  );

  const details = (
    <div className={cn('relative flex min-w-0 flex-col gap-1', className)} data-disable-details={name}>
      {off && compact && !lockedToLogin ? (
        <span id={`${id}-note`} className="min-w-0 text-cell text-muted" data-disable-note="">
          {offBriefly(disabled) ?? <span className="sr-only">Switched off</span>}
        </span>
      ) : off ? (
        <span id={`${id}-note`} className="min-w-0 text-meta leading-base text-muted" data-disable-note="">
          <span className="block" data-disable-headline="">
            {offHeadline(target, disabled, login?.id ?? '')}
          </span>
          <span className="block" data-disable-detail="">
            {disabledDetail(disabled)}
          </span>
        </span>
      ) : null}

      {lockedToLogin && login !== undefined ? (
        <p className="m-0 text-meta leading-base text-muted" data-disable-owner="login">
          Turn it back on from the login:{' '}
          <a
            href={login.href}
            onClick={followInApp}
            className="font-semibold text-accent underline"
            data-disable-login-link=""
          >
            {login.id}
          </a>
          .
        </p>
      ) : null}
      {refusal === null || compact ? null : (
        <p className="m-0 text-meta leading-base text-warn" data-disable-refused="">
          The switch is locked here: {refusal}
        </p>
      )}
      {failed === null && switching.error === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-disable-error="">
          {failed ?? switching.error}
        </p>
      )}

      {asking && !off ? (
        <div className="kt-panel flex flex-col gap-3 p-panel" data-disable-form="">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-reason`} className="text-ui font-semibold text-fg">
              Why <span className="font-normal text-faint">(optional)</span>
            </label>
            <input
              id={`${id}-reason`}
              className="kt-input"
              autoComplete="off"
              maxLength={REASON_LIMIT + 50}
              value={reason}
              placeholder="e.g. monthly spend limit reached"
              onChange={event => setReason(event.target.value)}
              data-disable-reason=""
            />
            {why === null ? null : <span className="text-meta text-err">{why}</span>}
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-until`} className="text-ui font-semibold text-fg">
              Switch back on
            </label>
            <span className="contents" data-disable-until="">
              <SelectBox
                id={`${id}-until`}
                label="Switch back on"
                value={choice}
                onChange={next => setChoice(next as UntilChoice)}
                options={UNTIL_CHOICES.map(option => ({ value: option.value, label: option.label }))}
              />
            </span>
            {choice === 'date' ? (
              <>
                <input
                  type="date"
                  aria-label="The day it comes back"
                  className="kt-input"
                  value={date}
                  onChange={event => setDate(event.target.value)}
                  data-disable-date=""
                />
                <span className="text-meta text-muted">It comes back at the start of that day, UTC.</span>
              </>
            ) : null}
            {until.kind === 'problem' && (choice !== 'date' || date !== '') ? (
              <span className="text-meta text-err" data-disable-until-problem="">
                {until.message}
              </span>
            ) : null}
          </div>
          <p className="m-0 text-meta leading-base text-muted">
            {BLOCKS_STARTS} {KEEPS_RUNNING}
          </p>
          <ChangeApplyPanel
            machineName={machineName}
            authority={changes.authority}
            busy={changes.busy}
            busyLabel="Switching off…"
            refusal={changes.refusal}
            submitLabel={`Switch off ${called}`}
            disabled={!online || until.kind === 'problem' || why !== null}
            onSubmit={() => void submit()}
          >
            <Button
              type="button"
              data-disable-cancel=""
              onClick={() => {
                changes.clear();
                setAsking(false);
              }}
            >
              Cancel
            </Button>
          </ChangeApplyPanel>
        </div>
      ) : null}
    </div>
  );

  if (children !== undefined) return <>{children({ toggle: control, details })}</>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-[20px] min-w-0 items-center justify-between gap-3">
        <h4 className="m-0 text-meta font-semibold uppercase text-muted">{title ?? 'Use for new starts'}</h4>
        {control}
      </div>
      {details}
    </div>
  );
}
