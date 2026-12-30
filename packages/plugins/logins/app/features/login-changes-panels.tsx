/**
 * The acts that change ONE login, on its page (today's Label, Switch off / on, Sign out and Remove): each says WHICH
 * change to make, stages it at Logins' own route and shows the daemon's own consequences before anything that removes
 * or signs out. `ChangeApplyPanel` is the last thing each shows: the button, the passkey sentence, the grant guidance.
 */
import { PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import { useEffect, useRef, useState } from 'react';
import { changeRefusalExplanation, cn } from '../ui.ts';
import { type LoginChangeView, type LoginView, REMOVE_IN_USE_SLOT } from '../../contract/index.ts';
import { CHANGE_GONE_SENTENCE, type LoginChanges } from '../lib/login-changes.ts';
import { Button, ChangeApplyPanel, Segmented } from '../ui.ts';
import { harnessName } from '../../contract/harness-words.ts';

const SIGN_OUT_VERSUS_REMOVE = 'Sign out keeps the login but it needs sign-in again. Remove deletes it.';

/**
 * Why this caller can never change a login from here, or `null`. Only a refusal a passkey would not fix counts: a step-up
 * is asked for by the carrier when the change applies, so the controls stay on for it.
 */
export const authorityRefusal = (changes: LoginChanges): string | null =>
  changes.authority?.kind === 'refused' ? changeRefusalExplanation(changes.authority.refusal) : null;

interface PanelProps {
  readonly login: LoginView;
  readonly machineName: string;
  readonly changes: LoginChanges;
  readonly reload: () => Promise<void>;
}

/**
 * Where a signed-in login goes in place of its maker: a gateway a person stands behind. Only a login that may have one shows it. The
 * sign-in itself is sent there, so that is said before Save.
 */
export function AddressEditor({ login, machineName, changes, reload }: PanelProps) {
  const now = login.goesTo?.address ?? '';
  const [address, setAddress] = useState(now);
  if (login.goesTo === undefined) return null;
  const wanted = address.trim();
  const save = async (): Promise<void> => {
    const result = await changes.apply({ kind: 'login.address', id: login.id, address: wanted === '' ? null : wanted });
    if (result.kind === 'applied') await reload();
  };
  return (
    <div className="flex flex-col gap-3" data-login-address="">
      <div className="fy-lg-field">
        <label htmlFor={`login-address-${login.id}`} className="text-ui font-semibold text-fg">
          Address
        </label>
        <input
          id={`login-address-${login.id}`}
          className="kt-input"
          autoComplete="off"
          inputMode="url"
          value={address}
          placeholder="https://gateway.example"
          onChange={event => setAddress(event.target.value)}
        />
        <span className="fy-lg-field__hint text-meta leading-base text-muted">
          Only for a gateway. Empty: the login goes to its maker.
        </span>
      </div>
      {wanted === '' || wanted === now ? null : (
        <span className="text-meta leading-base text-warn" data-login-address-sends="">
          Your sign-in itself is sent to this address, by a tool that already runs in your terminal, too. Use only one
          you trust.
        </span>
      )}
      {now === '' || wanted === now ? null : (
        <span className="text-meta leading-base text-warn" data-login-address-old="">
          A tool you started in a terminal may go on sending to the old address. Start it again.
        </span>
      )}
      {wanted === now ? null : (
        <ChangeApplyPanel
          machineName={machineName}
          authority={changes.authority}
          busy={changes.busy}
          refusal={changes.refusal}
          submitLabel="Save address"
          onSubmit={() => void save()}
        />
      )}
    </div>
  );
}

/** A label that tells logins with the same email apart. Only the person who chose it sees it. */
export function LabelEditor({ login, machineName, changes, reload }: PanelProps) {
  const [label, setLabel] = useState(login.label ?? '');
  const unchanged = label.trim() === (login.label ?? '');
  const save = async (): Promise<void> => {
    const trimmed = label.trim();
    const result = await changes.apply({ kind: 'login.label', id: login.id, label: trimmed === '' ? null : trimmed });
    if (result.kind === 'applied') await reload();
  };
  return (
    <div className="flex flex-col gap-3" data-login-label="">
      <div className="fy-lg-field">
        <label htmlFor={`login-label-${login.id}`} className="text-ui font-semibold text-fg">
          Nickname
        </label>
        <input
          id={`login-label-${login.id}`}
          className="kt-input"
          autoComplete="off"
          value={label}
          placeholder="e.g. studio laptop"
          onChange={event => setLabel(event.target.value)}
        />
        <span className="fy-lg-field__hint text-meta leading-base text-muted">
          Only you see this. It tells logins with the same email apart.
        </span>
      </div>
      {login.needsLabel ? (
        <span className="text-meta leading-base text-warn" data-login-needs-label="">
          Another {harnessName(login.harness)} login here has the same email. Give each a different nickname.
        </span>
      ) : null}
      {unchanged ? null : (
        <ChangeApplyPanel
          machineName={machineName}
          authority={changes.authority}
          busy={changes.busy}
          refusal={changes.refusal}
          submitLabel="Save nickname"
          onSubmit={() => void save()}
        />
      )}
    </div>
  );
}

const WAITS: readonly {
  readonly id: string;
  readonly label: string;
  readonly short: string;
  readonly ms: number | null;
}[] = [
  { id: 'until-on', label: 'Until I switch it back on', short: 'No limit', ms: null },
  { id: '1h', label: 'For an hour', short: '1 hour', ms: 3_600_000 },
  { id: '1d', label: 'For a day', short: '1 day', ms: 86_400_000 },
  { id: '1w', label: 'For a week', short: '1 week', ms: 604_800_000 },
];

/** Switch the login off without deleting it, or back on. Nothing running is stopped. */
export function DisableControl({
  login,
  machineName,
  changes,
  reload,
  now,
  onDone,
}: PanelProps & {
  readonly now: () => number;
  /** Called once a switch-off or switch-on has applied (held for the owner included), so a card can close its form. */
  readonly onDone?: () => void;
}) {
  const [reason, setReason] = useState('');
  const [wait, setWait] = useState('until-on');
  const off = login.disabled !== undefined;
  const toggle = async (): Promise<void> => {
    const ms = WAITS.find(entry => entry.id === wait)?.ms ?? null;
    const trimmed = reason.trim();
    const result = await changes.apply(
      off
        ? { kind: 'login.enable', id: login.id }
        : {
            kind: 'login.disable',
            id: login.id,
            ...(trimmed === '' ? {} : { reason: trimmed }),
            ...(ms === null ? {} : { until: new Date(now() + ms).toISOString() as never }),
          },
    );
    if (result.kind === 'applied') {
      setReason('');
      setWait('until-on');
      await reload();
      onDone?.();
    }
  };
  return (
    <div className="flex flex-col gap-3" data-login-disable={off ? 'off' : 'on'}>
      {off ? (
        <p className="m-0 text-cell leading-base text-warn" data-login-disabled-note="">
          Switched off{login.disabled?.reason === undefined ? '' : `: ${login.disabled.reason}`}. Nothing new starts on
          it; ferrets already on it keep going.
        </p>
      ) : (
        <>
          <div className="fy-lg-field">
            <label htmlFor={`login-disable-reason-${login.id}`} className="text-ui font-semibold text-fg">
              Switch off
            </label>
            <input
              id={`login-disable-reason-${login.id}`}
              className="kt-input"
              autoComplete="off"
              value={reason}
              placeholder="Why (optional)"
              onChange={event => setReason(event.target.value)}
            />
          </div>
          <div className="fy-lg-field">
            <span id={`login-disable-wait-${login.id}`} className="text-ui font-semibold text-fg">
              For how long
            </span>
            <span className="fy-lg-control">
              <Segmented
                label="For how long"
                value={wait}
                options={WAITS.map(entry => ({ id: entry.id, label: entry.short }))}
                onChange={setWait}
              />
            </span>
          </div>
        </>
      )}
      <ChangeApplyPanel
        machineName={machineName}
        authority={changes.authority}
        busy={changes.busy}
        refusal={changes.refusal}
        submitLabel={off ? 'Switch back on' : 'Switch off'}
        onSubmit={() => void toggle()}
      />
    </div>
  );
}

/**
 * The one switch of a login page (the card's "on for new starts" and "Allow automatic moves"): a 44 px target, the track and
 * knob drawn from theme tokens, and the state in words beside it, because a switch with no word is a bare shape.
 */
export function Switch({
  on,
  label,
  labelledBy,
  disabled,
  title,
  onClick,
}: {
  readonly on: boolean;
  /** The switch's own name; or `labelledBy`, the id of the text that names it. */
  readonly label?: string;
  readonly labelledBy?: string;
  readonly disabled: boolean;
  readonly title: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-labelledby={labelledBy}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className="-my-3 inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control px-1 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span
        aria-hidden="true"
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full border transition-colors',
          on ? 'border-accent bg-accent' : 'border-border-strong bg-surface-2',
        )}
      >
        <span
          className={cn(
            'absolute left-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full transition-transform',
            on ? 'translate-x-[18px] bg-accent-fg' : 'translate-x-[2px] bg-muted',
          )}
        />
      </span>
      <span className="ml-2 min-w-[1.75rem] text-left text-meta font-semibold text-fg" data-switch-word="">
        {on ? 'On' : 'Off'}
      </span>
    </button>
  );
}

/**
 * "Allow automatic moves", on until the owner turns it off: when BOTH the login a ferret is on and the login it would go to allow
 * it, the Warden moves the ferret by itself; any other pair is asked of the owner first. Turning it on again loosens what the
 * Warden may do, so the daemon applies it only for the owner (a passkey step-up off the machine) and holds anyone else's
 * edit; the sentence that says so is the change's own. Turning it off applies at once.
 */
export function AutoMoveControl({ login, changes, reload }: Omit<PanelProps, 'machineName'>) {
  const on = login.allowAutoMove === true;
  const refusal = authorityRefusal(changes);
  const labelId = `login-auto-move-${login.id}`;
  const toggle = async (): Promise<void> => {
    changes.clear();
    const result = await changes.apply({ kind: 'login.auto-move', id: login.id, allowed: !on });
    if (result.kind === 'applied') await reload();
  };
  return (
    <div className="mt-3 flex flex-col gap-1" data-login-auto-move={on ? 'on' : 'off'}>
      <div className="flex items-center justify-between gap-3">
        <span id={labelId} className="text-ui font-semibold text-fg">
          Allow automatic moves
        </span>
        <Switch
          on={on}
          labelledBy={labelId}
          disabled={changes.busy || refusal !== null}
          title={refusal ?? undefined}
          onClick={() => void toggle()}
        />
      </div>
      <span className="text-meta leading-base text-muted">
        When this login reaches its limit or its sign-in ends, the Warden moves its ferrets by itself to another login
        that allows it too. Turn it off to keep a login out: then it asks you first.
      </span>
      {changes.refusal === null ? null : (
        <p role="status" className="m-0 text-cell leading-base text-warn" data-login-auto-move-note="">
          {changes.refusal}
        </p>
      )}
    </div>
  );
}

/** Sign out: the harness's own logout. Asks first, with the daemon's own sentence about who else it signs out. */
export function SignOutZone({ login, machineName, changes, reload }: PanelProps) {
  const [asking, setAsking] = useState(false);
  if (!login.signOut.available) return null;
  const signOut = async (): Promise<void> => {
    const result = await changes.apply({ kind: 'login.signout', id: login.id });
    // A sign-out the harness could not do keeps the card open, with its reason, so the person sees it failed.
    if (result.kind === 'applied') {
      if (result.outcome.outcome === 'signed-out') setAsking(false);
      await reload();
    }
  };
  return asking ? (
    <div role="alert" className="fy-lg-open flex flex-col gap-3" data-login-sign-out="">
      <p className="m-0 text-row font-semibold text-fg">{login.signOut.sentence}</p>
      <ChangeApplyPanel
        machineName={machineName}
        authority={changes.authority}
        busy={changes.busy}
        busyLabel="Signing out…"
        refusal={changes.refusal}
        submitLabel="Sign out"
        variant="danger"
        onSubmit={() => void signOut()}
      >
        <Button type="button" data-sign-out-keep="" onClick={() => setAsking(false)}>
          Keep signed in
        </Button>
      </ChangeApplyPanel>
    </div>
  ) : (
    <div>
      <Button
        type="button"
        size="sm"
        data-login-sign-out-ask=""
        onClick={() => {
          changes.clear();
          setAsking(true);
        }}
      >
        Sign out…
      </Button>
    </div>
  );
}

/** Whether a runtime the person set up (not one Ferretry made from the login by itself) still uses the login. */
const usedByARuntime = (login: LoginView): boolean =>
  login.usedBy.some(name => !(login.usedByDerived ?? []).includes(name));

/**
 * Remove: stages the change first so the daemon's own consequences are on screen before the person confirms.
 *
 * A login a runtime still uses cannot go on its own: the runtimes on it move to another login or go with it, in the same apply.
 * That is Runtimes' (Logins cannot import it), so the zone OFFERS `logins.remove-in-use` and, where it is filled, hands the removal
 * to it; where nothing is placed, the daemon's own sentence and "Keep it" stand as they always did.
 */
export function RemoveZone({
  login,
  machineName,
  changes,
  onRemoved,
  askAtOnce = false,
  onKeep,
}: Omit<PanelProps, 'reload'> & {
  readonly onRemoved: () => void;
  /** A card's own Remove button already asked: stage at once instead of waiting for a second click. */
  readonly askAtOnce?: boolean;
  /** Called when the person keeps the login, so a card can fold the confirmation away. */
  readonly onKeep?: () => void;
}) {
  // A card's confirmation has a way out in every state: reading what removing it does, refused, and asking to confirm.
  const onCard = askAtOnce && onKeep !== undefined;
  const [staged, setStaged] = useState<LoginChangeView | null>(null);
  // The held change ran out and a new one was staged: the new card says so, or the press looks as if it did nothing.
  const [ranOut, setRanOut] = useState(false);
  const daemon = changes.daemon;
  const placed = useSlotHasUsablePanels(daemon ?? '', REMOVE_IN_USE_SLOT) && daemon !== undefined;
  // The person is deciding what happens to the runtimes on it: Runtimes' panel holds the removal from here.
  const [handedOver, setHandedOver] = useState(false);
  const hand = (): void => {
    changes.clear();
    setHandedOver(true);
  };
  const ask = async (): Promise<void> => {
    if (placed && usedByARuntime(login)) return hand();
    const result = await changes.stage({ kind: 'login.remove', id: login.id });
    if (result.kind === 'staged') return setStaged(result.staged);
    // Refused: a sentence is not a contract, so the logins are read again, and only what they say (a runtime on it) opens the choice.
    const fresh = placed ? await changes.readLogin?.(login.id) : undefined;
    if (fresh !== undefined && usedByARuntime(fresh)) hand();
  };
  // Once, when the card asks: a later render must not stage the same removal again.
  const asked = useRef(false);
  useEffect(() => {
    if (!askAtOnce || asked.current) return;
    asked.current = true;
    void ask();
  });
  const remove = async (): Promise<void> => {
    if (staged === null) return;
    const result = await changes.applyStaged(staged);
    if (result.kind === 'applied') {
      setStaged(null);
      onRemoved();
      return;
    }
    // The held change is gone (it expired): pressing Remove again would apply the same dead id for ever, so ask anew.
    if (result.sentence === CHANGE_GONE_SENTENCE) {
      setStaged(null);
      setRanOut(true);
      await ask();
    }
  };
  if (handedOver && daemon !== undefined)
    return (
      <div
        className="fy-lg-open flex w-full flex-col items-start gap-2"
        data-login-remove-zone=""
        data-login-remove-in-use=""
      >
        <PanelSlot
          daemon={daemon}
          slot={REMOVE_IN_USE_SLOT}
          subject={login.id}
          props={{
            loginId: login.id,
            name: login.label ?? login.email ?? login.id,
            onRemoved,
            onKeep: () => {
              changes.clear();
              setHandedOver(false);
              onKeep?.();
            },
          }}
        />
      </div>
    );
  return (
    <div className="fy-lg-open flex flex-col items-start gap-2" data-login-remove-zone="">
      <p className="m-0 text-meta leading-base text-muted" data-login-remove-hint="">
        {SIGN_OUT_VERSUS_REMOVE}
      </p>
      {staged === null ? (
        <>
          {onCard ? (
            <div className="flex flex-wrap items-center gap-2" data-login-remove-pending="">
              {changes.busy ? <Loading kind="bar" label="Checking what removing it does…" /> : null}
              <Button
                type="button"
                data-login-remove-keep=""
                onClick={() => {
                  changes.clear();
                  onKeep?.();
                }}
              >
                {changes.busy ? 'Cancel' : 'Keep it'}
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="danger"
              data-login-remove-ask=""
              disabled={changes.busy}
              onClick={() => void ask()}
            >
              Remove this login…
            </Button>
          )}
          {changes.refusal === null ? null : (
            <p role="alert" className="m-0 text-cell leading-base text-err" data-change-refusal="">
              {changes.refusal}
            </p>
          )}
        </>
      ) : (
        <div role="alert" className="flex w-full flex-col gap-3" data-login-remove="">
          {ranOut ? (
            <p className="m-0 text-cell leading-base text-muted" data-login-remove-ran-out="">
              The first one had run out. Press Remove once more.
            </p>
          ) : null}
          <p className="m-0 text-row font-semibold text-fg">{staged.summary}</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base text-muted">
            {staged.consequences.map(sentence => (
              <li key={sentence}>• {sentence}</li>
            ))}
          </ul>
          <ChangeApplyPanel
            machineName={machineName}
            authority={changes.authority}
            busy={changes.busy}
            busyLabel="Removing…"
            refusal={changes.refusal}
            submitLabel="Remove"
            variant="danger"
            onSubmit={() => void remove()}
          >
            <Button
              type="button"
              data-login-remove-keep=""
              onClick={() => {
                void changes.discard(staged);
                changes.clear();
                setStaged(null);
                onKeep?.();
              }}
            >
              Keep it
            </Button>
          </ChangeApplyPanel>
        </div>
      )}
    </div>
  );
}

/**
 * The switch on a login's card (docs/disabling.md): on, a tap asks for a reason and how long (the form is the
 * page's `DisableControl`, shown by the card); off, a tap switches it back on at once. Switching on only ever loosens
 * back to what was there and switching off tightens, so neither asks "are you sure". Nothing running is stopped.
 */
export function CardSwitch({
  login,
  name,
  changes,
  reload,
  asking,
  onAsk,
  onRefused,
  blocked = false,
}: Omit<PanelProps, 'machineName'> & {
  /** What the card calls this login. */
  readonly name: string;
  /** Another card's act is open: this switch waits for it to finish or be cancelled. */
  readonly blocked?: boolean;
  readonly asking: boolean;
  readonly onAsk: (asking: boolean) => void;
  /** Said where the card shows it, when switching back on is refused. */
  readonly onRefused: (sentence: string | null) => void;
}) {
  const off = login.disabled !== undefined;
  // Only a refusal a passkey would not fix locks the switch; a step-up is asked for by the carrier when it applies.
  const refusal = authorityRefusal(changes);
  const toggle = async (): Promise<void> => {
    changes.clear();
    onRefused(null);
    if (!off) return onAsk(!asking);
    const result = await changes.apply({ kind: 'login.enable', id: login.id });
    if (result.kind === 'applied') await reload();
    else onRefused(result.sentence);
  };
  return (
    <span
      className="relative z-10 inline-flex shrink-0"
      data-login-switch={login.id}
      data-login-switch-state={off ? 'off' : 'on'}
    >
      <Switch
        on={!off}
        label={`${name}: ${off ? 'off' : 'on'} for new starts`}
        disabled={changes.busy || blocked || refusal !== null}
        title={refusal ?? undefined}
        onClick={() => void toggle()}
      />
    </span>
  );
}
