/**
 * THE CONNECTION PREFERENCE FOR ONE MACHINE — Auto, Direct only, WebRTC only, Tunnel only or Relay only
 * (`docs/relay-protocol.md` §15 "The choice").
 *
 * One labelled radio group, used in two places so the two cannot drift: Settings › This device lists
 * every paired machine with one of these, and the machine's Connection status carries one for itself.
 * Both write the same per-device, per-machine value, and the router walks whatever it says.
 *
 * AN OPTION THAT CANNOT CARRY ANYTHING RIGHT NOW IS STILL OFFERED, AND SAYS WHY. §15 makes a preference
 * that leaves nothing to try a STATED failure, never a silent fall back, so hiding the option would
 * hide the very sentence a person needs: the note under it is what they would otherwise have to choose
 * it to discover.
 *
 * A TUNNEL IS OPT-IN PER MACHINE (§15), so while it is off the card that turns it on stands under the options, whatever
 * is chosen: the default walks a tunnel too. The same card then says what became of it — coming, unable to run on this
 * machine (and what is missing), or up while this page still uses the relay — because a switch that only disappears
 * reads as done.
 */

import { Check } from 'lucide-react';
import './carrier-preference.css';
import { ActionButton, WaitsForYourOk } from '@ferretry/app/ui';
import { useEffect, useId, useRef, useState } from 'react';
import {
  CARRIER_PREFERENCE_LABEL,
  CARRIER_SETTINGS,
  type CarrierSetting,
  DEFAULT_SETTING_LABEL,
} from '../../lib/carrier-preference.ts';
import type { DirectNote } from '../../lib/direct-address.ts';
import { type TunnelCheck, tunnelCheckFailed } from '../../lib/tunnel-blocked.ts';
import { cn } from '../../lib/class-names.ts';
import {
  TUNNEL_APPROVE_AT_MACHINE,
  TUNNEL_APPROVE_COMMAND,
  TUNNEL_CONFIG_FILE,
  TUNNEL_HELD_DETAIL,
  TUNNEL_PROGRAM_CHANGED,
  TUNNEL_PROGRAM_MISSING,
  type TunnelStatusView,
} from '../../../contract/index.ts';
type TunnelSwitchState = { readonly kind: 'unknown' } | { readonly kind: 'known'; readonly view: TunnelStatusView };
import { Button } from '../../shell/primitives.tsx';
import { TunnelProgram } from './tunnel-program.tsx';

/** What each preference does, in plain words and as few as will do. */
const CARRIER_PREFERENCE_DESCRIPTION: Readonly<Record<CarrierSetting, string>> = {
  default:
    'Auto, because nothing was chosen: opens on what answers first, then moves once to the tunnel or to WebRTC as soon as that works. WebRTC asks Cloudflare’s public STUN server for the public address of this device and of the machine, and nothing else. Choose Relay only or Tunnel only to never use it. If nothing answers, the address this device paired over.',
  auto: 'Opens on what answers first. From a relay it moves once, to the tunnel or to WebRTC, as soon as that works.',
  direct: 'Straight to this machine’s own address. Works on the same network or over a VPN.',
  webrtc:
    'Straight from this device to the machine, also from elsewhere. A relay only introduces the two. It waits until that works.',
  tunnel: 'Through this machine’s Cloudflare tunnel.',
  relay: 'Through a relay server, which cannot read what passes. Nothing else, even when it can’t be reached.',
};

/** The same, in one line each: what a card says until "More" is pressed. The words Relay, WebRTC and tunnel stay; the reasons go behind "More". */
const CARRIER_PREFERENCE_SHORT: Readonly<Record<CarrierSetting, string>> = {
  default: 'Opens over the relay or the tunnel, whichever answers first, then moves to the cheaper way.',
  auto: 'Whichever answers first.',
  direct: 'This machine’s own address.',
  webrtc: 'Straight to the machine, also from elsewhere.',
  tunnel: 'Through its Cloudflare tunnel.',
  relay: 'Through a relay server.',
};

/** What a selector needs to know about one machine to say what each option would do. */
export interface CarrierPreferenceAvailability {
  /** Whether this build can dial WebRTC at all. */
  readonly webrtc: boolean;
  /**
   * Why "Tunnel only" would carry nothing for this machine — "Not set up by the operator." or "This
   * machine has no tunnel yet." — or `undefined` when there is a tunnel to dial, or it is not known yet.
   */
  readonly tunnelNote?: string | undefined;
  /**
   * Whether the machine PUBLISHES a tunnel right now. `false` makes "Tunnel only" something this device cannot save: it
   * would leave the device with no way to reach the machine at all, so it is greyed with the reason. `undefined` is
   * "not known", which refuses nothing. A device already on "Tunnel only" keeps it ticked (and can change it).
   */
  readonly tunnelPublished?: boolean | undefined;
  /** What is said under "Direct only" for this machine, and whether this page can choose it at all. */
  readonly directNote?: DirectNote | undefined;
  /** What the machine says about its own tunnel switch, once it has said anything. */
  readonly tunnel?: TunnelSwitchOffer | undefined;
  /**
   * A check from THIS device, run when "Tunnel only" is chosen: the choice is kept only when it passes, and the page keeps
   * the way it has until then. Absent where nothing can open a socket: the choice is kept as it was.
   */
  readonly checkTunnel?: (() => Promise<TunnelCheck>) | undefined;
}

/** One machine's tunnel switch, as a selector offers it. */
interface TunnelSwitchOffer {
  /** The daemon's one line about its tunnel — "Tunnel: off (opt-in) — turn on with …" when it is off. */
  readonly sentence: string;
  /** The machine, for the press that installs a missing program there; absent where the page cannot say. */
  readonly daemon?: string | undefined;
  /** Whether the tunnel is switched off for this machine, which is the opt-in default. */
  readonly off: boolean;
  /** Where the machine says its tunnel is. */
  readonly state: TunnelStatusView['state'];
  /** Moves this page to the tunnel, present only while this page is on the relay and its setting dials a tunnel. */
  readonly useNow?: (() => void) | undefined;
  /** The tunnel came up while this page was open: it carries this page now, or it is only on. */
  readonly arrived?: 'in-use' | 'on' | undefined;
  /** Turns the tunnel on. Resolves `held` when it waits for the owner's approval; rejects with the daemon's own sentence when it refuses. */
  readonly turnOn: () => Promise<'applied' | 'held'>;
  /** Asks the machine again, once the owner has approved: resolves whether its tunnel is now on. */
  readonly recheck: () => Promise<boolean>;
}

/**
 * A machine's switch as a selector offers it, or nothing until the machine has answered — and nothing
 * for a daemon older than the switch, whose tunnel was never opt-in.
 */
export const tunnelSwitchOffer = (
  state: TunnelSwitchState | undefined,
  turnOn: () => Promise<{ readonly kind: 'applied' | 'held' }>,
  recheck: () => Promise<TunnelSwitchState | undefined>,
  page: Pick<TunnelSwitchOffer, 'useNow' | 'arrived' | 'daemon'> = {},
): TunnelSwitchOffer | undefined =>
  state?.kind === 'known'
    ? {
        sentence: state.view.sentence,
        off: !state.view.enabled,
        state: state.view.state,
        ...page,
        turnOn: async () => (await turnOn()).kind,
        recheck: async () => {
          const again = await recheck();
          return again?.kind === 'known' && again.view.enabled;
        },
      }
    : undefined;

/** Asked for as long as the machine's tunnel is off. */
const TUNNEL_OFFER_QUESTION = 'Turn on a Cloudflare tunnel for this machine?';

/** What saying yes does, and how to undo it. */
const TUNNEL_OFFER_DETAIL =
  'Ferretry’s hosted service gives this machine its own Cloudflare hostname. Cloudflare carries the ' +
  'encrypted session and cannot read it. Turn it off again at the machine with fy tunnel off.';

/** Said with the question where the choice made here never dials a tunnel. */
const notUsedHere = (setting: CarrierSetting): string | undefined =>
  walksTunnel(setting)
    ? undefined
    : `This device is set to ${CARRIER_PREFERENCE_LABEL[setting]}, so it will not use the tunnel until you change that.`;

const TUNNEL_COMING_TITLE = 'The tunnel is connecting…';
const TUNNEL_COMING_DETAIL = 'This page changes over to it by itself.';
/** How often a switch that waits for the owner is asked about: they may approve it on another device. */
const HELD_ASK_MS = 5_000;
const TUNNEL_CANNOT_RUN_TITLE = 'The tunnel cannot start on this machine';
const TUNNEL_PROGRAM_TITLE = 'The tunnel needs a program: cloudflared';
const TUNNEL_PROGRAM_CHANGED_TITLE = 'Ferretry’s cloudflared was changed on this machine';
const TUNNEL_PROGRAM_CHANGED_DETAIL = 'It is not the file Ferretry put there, so it was not started. Install it again.';
const TUNNEL_ARRIVED_TITLE = {
  'in-use': 'The tunnel is on, and this page uses it now',
  on: 'The tunnel is on',
} as const;
const TUNNEL_UNUSED_TITLE = 'The tunnel is on, but this page still uses the relay';

/** The machine's sentence without the words the card's title already says. */
const cannotRunReason = (sentence: string): string => sentence.replace(/^Tunnel: on, but unavailable — /u, '');

/** Said under Tunnel only for a machine whose tunnel is switched off. */
const TUNNEL_OFF_NOTE = 'Off for this machine — tunnels are opt-in.';

/** The settings that dial this machine's tunnel once it has one. The default is Auto, so it does too (§15). */
export const walksTunnel = (setting: CarrierSetting): setting is 'default' | 'tunnel' | 'auto' =>
  setting === 'default' || setting === 'tunnel' || setting === 'auto';

/** Said under WebRTC only in a build with no dialer. */
const WEBRTC_UNAVAILABLE_NOTE = 'WebRTC isn’t available in this build yet.';

export interface CarrierPreferenceSelectorProps {
  readonly value: CarrierSetting;
  readonly onChange: (setting: CarrierSetting) => void;
  readonly availability: CarrierPreferenceAvailability;
  /** The group's visible name: "Connection preference", or the machine's name in a list of machines. */
  readonly legend: string;
  /** Visually hide the legend where a heading already names the group. */
  readonly legendHidden?: boolean;
}

/**
 * Why this preference cannot be SAVED right now, or `undefined` when it can: "Tunnel only" while the machine publishes
 * no tunnel carries nothing, and a device that saved it could not even reach the machine to change it back. "Direct only" the
 * same, where the browser blocks the machine's address.
 */
const refusalFor = (preference: CarrierSetting, availability: CarrierPreferenceAvailability): string | undefined => {
  if (preference === 'direct')
    return availability.directNote?.blocked === true ? availability.directNote.note : undefined;
  if (preference !== 'tunnel' || availability.tunnelPublished !== false) return undefined;
  return availability.tunnel?.off === true
    ? TUNNEL_ONLY_OFF_REFUSAL
    : (availability.tunnelNote ?? TUNNEL_ONLY_NONE_REFUSAL);
};

/** Said under the greyed "Tunnel only" when the machine’s tunnel is switched off. */
const TUNNEL_ONLY_OFF_REFUSAL = 'Off for this machine — tunnels are opt-in. Turn it on below.';

/** Said under the greyed "Tunnel only" when the machine publishes no tunnel. */
const TUNNEL_ONLY_NONE_REFUSAL = 'This machine has no tunnel yet.';

const noteFor = (preference: CarrierSetting, availability: CarrierPreferenceAvailability): string | undefined => {
  if (preference === 'webrtc' && !availability.webrtc) return WEBRTC_UNAVAILABLE_NOTE;
  if (preference === 'direct') return availability.directNote?.note;
  if (preference === 'tunnel') return availability.tunnel?.off === true ? TUNNEL_OFF_NOTE : availability.tunnelNote;
  return undefined;
};

const CARD = 'flex min-w-0 flex-col gap-1 rounded-panel border border-border bg-surface-2 px-panel py-2 fy-cp__wide';
/** The same card after "Turn on": as high as it on a phone, so nothing moves under the finger. */
const FOLLOWS = `${CARD} fy-cp__follows`;

/** The switch waits for the owner's OK: how to give it, asked about again by itself, and never drawn as a failure. */
function TunnelHeld({ offer, onBack }: { readonly offer: TunnelSwitchOffer; readonly onBack: () => void }) {
  const id = useId();
  const [stillWaiting, setStillWaiting] = useState(false);
  const check = async (): Promise<void> => {
    setStillWaiting(false);
    try {
      // Once the tunnel is on the offer goes away by itself; otherwise the approval has not arrived yet.
      if (!(await offer.recheck())) setStillWaiting(true);
    } catch {
      setStillWaiting(true);
    }
  };
  // The owner may approve it on another device, and nothing tells this page: it is asked while the card waits.
  const recheck = useRef(offer.recheck);
  recheck.current = offer.recheck;
  useEffect(() => {
    // One at a time: on a slow link the last answer may still be on its way.
    let asking = false;
    const timer = setInterval(() => {
      if (asking) return;
      asking = true;
      void recheck
        .current()
        .catch(() => undefined)
        .finally(() => {
          asking = false;
        });
    }, HELD_ASK_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <section aria-labelledby={`${id}-question`} data-tunnel-offer="held" className={CARD}>
      <p id={`${id}-question`} role="status" className="m-0 text-ui font-semibold text-fg" data-tunnel-held="">
        The tunnel is not on yet
      </p>
      <p className="m-0 text-meta leading-tight text-muted" data-tunnel-held-detail="">
        {TUNNEL_HELD_DETAIL}
      </p>
      <WaitsForYourOk daemon={offer.daemon} file={TUNNEL_CONFIG_FILE} onAnswered={() => void check()} />
      <p className="m-0 text-meta leading-tight text-fg" data-tunnel-approve-machine="">
        {TUNNEL_APPROVE_AT_MACHINE}
        <code className="mt-1 block overflow-x-auto whitespace-nowrap font-mono">{TUNNEL_APPROVE_COMMAND}</code>
      </p>
      {stillWaiting ? (
        <p className="m-0 text-meta leading-tight text-warn" data-tunnel-still-waiting="">
          Still waiting: it has not been approved yet.
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap gap-2">
        <ActionButton
          type="button"
          variant="primary"
          size="sm"
          className="min-h-[44px]"
          busyLabel="Checking…"
          onAction={check}
        >
          Check again
        </ActionButton>
        <Button type="button" variant="ghost" size="sm" className="min-h-[44px]" onClick={onBack}>
          Back
        </Button>
      </div>
    </section>
  );
}

/**
 * "Turn on a Cloudflare tunnel for this machine?" — asked under the group, never as a modal: the choice
 * is already made and kept, and this is only whether to give it a tunnel to walk.
 */
function TunnelOffer({ offer, unused }: { readonly offer: TunnelSwitchOffer; readonly unused: string | undefined }) {
  const id = useId();
  const [phase, setPhase] = useState<'asking' | 'held'>('asking');
  const [error, setError] = useState<string | undefined>(undefined);
  const turnOn = async (): Promise<void> => {
    setError(undefined);
    try {
      // A held switch is not a failure: the owner has to approve it, and the card says how.
      setPhase((await offer.turnOn()) === 'held' ? 'held' : 'asking');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setPhase('asking');
    }
  };
  if (phase === 'held') return <TunnelHeld offer={offer} onBack={() => setPhase('asking')} />;
  return (
    <section aria-labelledby={`${id}-question`} data-tunnel-offer="" className={CARD}>
      <p id={`${id}-question`} className="m-0 text-ui font-semibold text-fg">
        {TUNNEL_OFFER_QUESTION}
      </p>
      <p className="m-0 text-meta leading-tight text-muted">{TUNNEL_OFFER_DETAIL}</p>
      {unused === undefined ? null : (
        <p className="m-0 text-meta leading-tight text-fg" data-tunnel-unused-here="">
          {unused}
        </p>
      )}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-meta leading-tight text-err" data-tunnel-offer-error="">
          {error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap gap-2">
        <ActionButton
          type="button"
          variant="primary"
          size="sm"
          className="min-h-[44px]"
          busyLabel="Turning on…"
          onAction={turnOn}
        >
          Turn on
        </ActionButton>
      </div>
    </section>
  );
}

/** What became of a tunnel that is switched on, for as long as there is something to say or do about it. */
function TunnelProgress({ offer, unused }: { readonly offer: TunnelSwitchOffer; readonly unused: string | undefined }) {
  const [error, setError] = useState<string | undefined>(undefined);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (offer.state !== 'unavailable') setHeld(false);
  }, [offer.state]);
  if (offer.state === 'unavailable' && held) return <TunnelHeld offer={offer} onBack={() => setHeld(false)} />;
  if (offer.state === 'unavailable') {
    const changed = offer.sentence.includes(TUNNEL_PROGRAM_CHANGED);
    const missing = changed || offer.sentence.includes(TUNNEL_PROGRAM_MISSING);
    const again = async (): Promise<void> => {
      setError(undefined);
      try {
        setHeld((await offer.turnOn()) === 'held');
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    };
    return (
      <section className={FOLLOWS} data-tunnel-state="unavailable">
        {missing && !changed ? (
          // Nothing is broken: a program is still to come, so this is said in ordinary ink.
          <p role="status" className="m-0 text-ui font-semibold text-fg">
            {TUNNEL_PROGRAM_TITLE}
          </p>
        ) : (
          <p role="alert" className="m-0 text-ui font-semibold text-err">
            {changed ? TUNNEL_PROGRAM_CHANGED_TITLE : TUNNEL_CANNOT_RUN_TITLE}
          </p>
        )}
        {missing && !changed ? null : (
          <p className="m-0 text-meta leading-tight text-fg [overflow-wrap:anywhere]" data-tunnel-remedy="">
            {changed ? TUNNEL_PROGRAM_CHANGED_DETAIL : cannotRunReason(offer.sentence)}
          </p>
        )}
        {missing ? <TunnelProgram daemon={offer.daemon} onInstalled={again} onAgain={again} /> : null}
        {error === undefined ? null : (
          <p role="alert" className="m-0 text-meta leading-tight text-err">
            {error}
          </p>
        )}
        {missing ? null : (
          <div className="mt-1">
            <ActionButton
              type="button"
              variant="primary"
              size="sm"
              className="min-h-[44px]"
              busyLabel="Trying…"
              onAction={again}
            >
              Try again
            </ActionButton>
          </div>
        )}
      </section>
    );
  }
  // It stays while the page is moving and where the page will not move: a card that goes takes its height with it.
  if (offer.state === 'up' && offer.useNow === undefined && offer.arrived !== undefined)
    return (
      <section className={FOLLOWS} data-tunnel-state="arrived">
        <p role="status" className="m-0 text-ui font-semibold text-fg">
          {TUNNEL_ARRIVED_TITLE[offer.arrived]}
        </p>
        {unused === undefined ? null : <p className="m-0 text-meta leading-tight text-muted">{unused}</p>}
      </section>
    );
  if (offer.state === 'up')
    return offer.useNow === undefined ? null : (
      <section className={FOLLOWS} data-tunnel-state="unused">
        <p role="status" className="m-0 text-ui font-semibold text-fg">
          {TUNNEL_UNUSED_TITLE}
        </p>
        <div className="mt-1">
          <Button type="button" variant="primary" size="sm" className="min-h-[44px]" onClick={offer.useNow}>
            Use the tunnel
          </Button>
        </div>
      </section>
    );
  return (
    <section className={FOLLOWS} data-tunnel-state="coming">
      <p role="status" className="m-0 text-ui font-semibold text-fg">
        {TUNNEL_COMING_TITLE}
      </p>
      {unused === undefined && offer.useNow === undefined ? null : (
        <p className="m-0 text-meta leading-tight text-muted">{unused ?? TUNNEL_COMING_DETAIL}</p>
      )}
      <p className="m-0 text-meta leading-tight text-muted [overflow-wrap:anywhere]">{offer.sentence}</p>
    </section>
  );
}

/** Said while this device opens the tunnel's address, before "Tunnel only" is kept. */
export const TUNNEL_CHECKING = 'Checking that this device can open the tunnel…';

export function CarrierPreferenceSelector({
  value,
  onChange,
  availability,
  legend,
  legendHidden = false,
}: CarrierPreferenceSelectorProps) {
  // One name per group: two machines' groups on one page must not share a radio set.
  const name = useId();
  const [more, setMore] = useState(false);
  // "Tunnel only" is kept only after this device opened the tunnel: what the check is doing, and what it found.
  const [checking, setChecking] = useState(false);
  const [notKept, setNotKept] = useState<string | undefined>(undefined);
  const drawn = useRef(true);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  const choose = (preference: CarrierSetting): void => {
    setNotKept(undefined);
    const check = availability.checkTunnel;
    if (preference !== 'tunnel' || check === undefined || preference === value) {
      onChange(preference);
      return;
    }
    setChecking(true);
    check()
      .catch((): TunnelCheck => ({ ok: false, reason: 'this device could not run the check' }))
      .then(result => {
        if (!drawn.current) return;
        setChecking(false);
        if (result.ok) onChange(preference);
        else setNotKept(tunnelCheckFailed(result.reason));
      });
  };
  const moreId = `${name}-more`;
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" data-carrier-preference={value}>
      <legend className={legendHidden ? 'sr-only' : 'mb-1 text-ui font-semibold text-fg'}>{legend}</legend>
      <div className="fy-cp">
        <button
          type="button"
          className="mb-1 flex min-h-[44px] items-center border-0 bg-transparent p-0 text-ui font-semibold text-accent underline"
          aria-expanded={more}
          aria-controls={moreId}
          data-carrier-preference-more=""
          onClick={() => setMore(open => !open)}
        >
          {more ? 'Less' : 'More'}
        </button>
        <div className="fy-cp__grid" id={moreId}>
          {CARRIER_SETTINGS.map(preference => {
            const checked = preference === value;
            // Refused (greyed) only while it is not the ticked one: a device already on it can still see it and leave it.
            const refused = checked ? undefined : refusalFor(preference, availability);
            const note = refused ?? noteFor(preference, availability);
            const noteId = `${name}-${preference}-note`;
            return (
              <label
                key={preference}
                data-carrier-preference-option={preference}
                data-carrier-preference-refused={refused === undefined ? undefined : ''}
                className={cn(
                  'flex min-h-[52px] min-w-0 flex-col items-start justify-center gap-0.5 rounded-control border px-control-x py-2 text-left transition-colors has-[:focus-visible]:outline-focus has-[:focus-visible]:outline-offset-focus',
                  refused !== undefined && 'cursor-not-allowed',
                  refused === undefined && 'cursor-pointer',
                  checked ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface-2 text-fg',
                  !checked && refused === undefined && 'hover:border-accent',
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={preference}
                  checked={checked}
                  disabled={refused !== undefined || checking}
                  onChange={() => (refused === undefined ? choose(preference) : undefined)}
                  className="sr-only"
                  {...(note === undefined ? {} : { 'aria-describedby': noteId })}
                />
                <span
                  className={cn(
                    'flex w-full items-center gap-2 text-ui font-semibold',
                    refused !== undefined && 'opacity-60',
                  )}
                >
                  {preference === 'default' ? DEFAULT_SETTING_LABEL : CARRIER_PREFERENCE_LABEL[preference]}
                  {checked ? <Check size={14} className="ml-auto shrink-0" aria-hidden="true" /> : null}
                </span>
                <span className={cn('text-meta leading-tight text-muted', refused !== undefined && 'opacity-60')}>
                  {more ? CARRIER_PREFERENCE_DESCRIPTION[preference] : CARRIER_PREFERENCE_SHORT[preference]}
                </span>
                {note === undefined ? null : (
                  <span id={noteId} className="text-meta leading-tight text-warn" data-carrier-preference-note="">
                    {note}
                  </span>
                )}
              </label>
            );
          })}
          {availability.tunnel === undefined ? null : availability.tunnel.off ? (
            <TunnelOffer offer={availability.tunnel} unused={notUsedHere(value)} />
          ) : (
            <TunnelProgress offer={availability.tunnel} unused={notUsedHere(value)} />
          )}
        </div>
        {checking ? (
          <p role="status" className="m-0 mt-1 text-meta leading-tight text-muted" data-tunnel-check="checking">
            {TUNNEL_CHECKING}
          </p>
        ) : notKept === undefined ? null : (
          <p role="status" className="m-0 mt-1 text-meta leading-tight text-warn" data-tunnel-check="failed">
            {notKept}
          </p>
        )}
      </div>
    </fieldset>
  );
}
