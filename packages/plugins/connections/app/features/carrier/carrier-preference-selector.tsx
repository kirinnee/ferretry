/**
 * THE CONNECTION PREFERENCE FOR ONE MACHINE — Auto, WebRTC only, Tunnel only or Relay only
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
 * A TUNNEL IS OPT-IN PER MACHINE (§15), so choosing one that would walk it — Tunnel only, or Auto — for a
 * machine whose tunnel is switched off asks, once, whether to turn it on. Saying no keeps the choice: Auto
 * simply walks the other carriers, and Tunnel only says why it has nothing to try.
 */

import { Check } from 'lucide-react';
import './carrier-preference.css';
import { ActionButton } from '@ferretry/app/ui';
import { useId, useState } from 'react';
import {
  CARRIER_PREFERENCE_LABEL,
  CARRIER_SETTINGS,
  type CarrierSetting,
  DEFAULT_SETTING_LABEL,
} from '../../lib/carrier-preference.ts';
import { cn } from '../../lib/class-names.ts';
import {
  TUNNEL_APPROVE_AT_MACHINE,
  TUNNEL_APPROVE_COMMAND,
  TUNNEL_APPROVE_IN_APP,
  TUNNEL_HELD_DETAIL,
  TUNNEL_HELD_TITLE,
  type TunnelStatusView,
} from '../../../contract/index.ts';
type TunnelSwitchState = { readonly kind: 'unknown' } | { readonly kind: 'known'; readonly view: TunnelStatusView };
import { Button } from '../../shell/primitives.tsx';

/** What each preference does, in one line. WebRTC's says the relay only introduces — §15's own words. */
const CARRIER_PREFERENCE_DESCRIPTION: Readonly<Record<CarrierSetting, string>> = {
  default:
    'Through the Cloudflare tunnel when this machine has one; if the tunnel is slow to answer, a relay is tried alongside it and the first to answer carries. If neither can be reached, this device uses the direct connection it was paired over, and says so.',
  auto: 'Direct first, then WebRTC, then a Cloudflare tunnel raced against a relay — whichever answers.',
  webrtc: 'Peer to peer. The relay is used only to introduce the two ends.',
  tunnel: 'Through this machine’s Cloudflare tunnel, and nothing else.',
  relay:
    'Through a relay — the machine’s own, or Ferretry’s hosted one — and nothing else, even when it can’t be reached.',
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
  /** What the machine says about its own tunnel switch, once it has said anything. */
  readonly tunnel?: TunnelSwitchOffer | undefined;
}

/** One machine's tunnel switch, as a selector offers it. */
interface TunnelSwitchOffer {
  /** The daemon's one line about its tunnel — "Tunnel: off (opt-in) — turn on with …" when it is off. */
  readonly sentence: string;
  /** Whether the tunnel is switched off for this machine, which is the opt-in default. */
  readonly off: boolean;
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
): TunnelSwitchOffer | undefined =>
  state?.kind === 'known'
    ? {
        sentence: state.view.sentence,
        off: !state.view.enabled,
        turnOn: async () => (await turnOn()).kind,
        recheck: async () => {
          const again = await recheck();
          return again?.kind === 'known' && again.view.enabled;
        },
      }
    : undefined;

/** Asked when a preference that walks the tunnel is chosen for a machine whose tunnel is off. */
const TUNNEL_OFFER_QUESTION = 'Turn on a Cloudflare tunnel for this machine?';

/** What saying yes does, and how to undo it. */
const TUNNEL_OFFER_DETAIL =
  'Ferretry’s hosted service gives this machine its own Cloudflare hostname. Cloudflare carries the ' +
  'encrypted session and cannot read it. Turn it off again at the machine with fy daemon tunnel off.';

/** Said under Tunnel only for a machine whose tunnel is switched off. */
const TUNNEL_OFF_NOTE = 'Off for this machine — tunnels are opt-in.';

/** The preferences that walk a tunnel, and so are worth turning one on for. */
const walksTunnel = (preference: CarrierSetting): boolean => preference === 'tunnel' || preference === 'auto';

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
 * no tunnel carries nothing, and a device that saved it could not even reach the machine to change it back.
 */
const refusalFor = (preference: CarrierSetting, availability: CarrierPreferenceAvailability): string | undefined => {
  if (preference !== 'tunnel' || availability.tunnelPublished !== false) return undefined;
  return availability.tunnel?.off === true
    ? TUNNEL_ONLY_OFF_REFUSAL
    : (availability.tunnelNote ?? TUNNEL_ONLY_NONE_REFUSAL);
};

/** Said under the greyed "Tunnel only" when the machine’s tunnel is switched off. */
const TUNNEL_ONLY_OFF_REFUSAL = 'Off for this machine — tunnels are opt-in. Choose Auto to turn one on.';

/** Said under the greyed "Tunnel only" when the machine publishes no tunnel. */
const TUNNEL_ONLY_NONE_REFUSAL = 'This machine has no tunnel yet.';

const noteFor = (preference: CarrierSetting, availability: CarrierPreferenceAvailability): string | undefined => {
  if (preference === 'webrtc' && !availability.webrtc) return WEBRTC_UNAVAILABLE_NOTE;
  if (preference === 'tunnel') return availability.tunnel?.off === true ? TUNNEL_OFF_NOTE : availability.tunnelNote;
  return undefined;
};

/**
 * "Turn on a Cloudflare tunnel for this machine?" — asked under the group, never as a modal: the choice
 * is already made and kept, and this is only whether to give it a tunnel to walk.
 */
function TunnelOffer({ offer }: { readonly offer: TunnelSwitchOffer }) {
  const id = useId();
  const [phase, setPhase] = useState<'asking' | 'working' | 'held' | 'dismissed'>('asking');
  const [stillWaiting, setStillWaiting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  if (phase === 'dismissed') return null;
  const turnOn = async (): Promise<void> => {
    setPhase('working');
    setError(undefined);
    try {
      // A held switch is not a failure: the owner has to approve it, and the card says how.
      setPhase((await offer.turnOn()) === 'held' ? 'held' : 'asking');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setPhase('asking');
    }
  };
  const check = async (): Promise<void> => {
    setStillWaiting(false);
    try {
      // Once the tunnel is on the offer goes away by itself; otherwise the approval has not arrived yet.
      if (!(await offer.recheck())) setStillWaiting(true);
    } catch {
      setStillWaiting(true);
    }
  };
  if (phase === 'held')
    return (
      <section
        aria-labelledby={`${id}-question`}
        data-tunnel-offer="held"
        className="flex min-w-0 flex-col gap-1 rounded-panel border border-border bg-surface-2 px-panel py-2 fy-cp__wide"
      >
        <p id={`${id}-question`} role="status" className="m-0 text-ui font-semibold text-fg" data-tunnel-held="">
          {TUNNEL_HELD_TITLE}
        </p>
        <p className="m-0 text-meta leading-tight text-muted" data-tunnel-held-detail="">
          {TUNNEL_HELD_DETAIL}
        </p>
        <p className="m-0 text-meta leading-tight text-fg" data-tunnel-approve-app="">
          {TUNNEL_APPROVE_IN_APP}
        </p>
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
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-[44px]"
            onClick={() => setPhase('dismissed')}
          >
            Dismiss
          </Button>
        </div>
      </section>
    );
  return (
    <section
      aria-labelledby={`${id}-question`}
      data-tunnel-offer=""
      className="flex min-w-0 flex-col gap-1 rounded-panel border border-border bg-surface-2 px-panel py-2 fy-cp__wide"
    >
      <p id={`${id}-question`} className="m-0 text-ui font-semibold text-fg">
        {TUNNEL_OFFER_QUESTION}
      </p>
      <p className="m-0 text-meta leading-tight text-muted">{TUNNEL_OFFER_DETAIL}</p>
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
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-[44px]"
          disabled={phase === 'working'}
          onClick={() => setPhase('dismissed')}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}

export function CarrierPreferenceSelector({
  value,
  onChange,
  availability,
  legend,
  legendHidden = false,
}: CarrierPreferenceSelectorProps) {
  // One name per group: two machines' groups on one page must not share a radio set.
  const name = useId();
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" data-carrier-preference={value}>
      <legend className={legendHidden ? 'sr-only' : 'mb-1 text-ui font-semibold text-fg'}>{legend}</legend>
      <div className="fy-cp">
        <div className="fy-cp__grid">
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
                  disabled={refused !== undefined}
                  onChange={() => (refused === undefined ? onChange(preference) : undefined)}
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
                  {CARRIER_PREFERENCE_DESCRIPTION[preference]}
                </span>
                {note === undefined ? null : (
                  <span id={noteId} className="text-meta leading-tight text-warn" data-carrier-preference-note="">
                    {note}
                  </span>
                )}
              </label>
            );
          })}
          {availability.tunnel?.off === true && walksTunnel(value) ? <TunnelOffer offer={availability.tunnel} /> : null}
        </div>
      </div>
    </fieldset>
  );
}
