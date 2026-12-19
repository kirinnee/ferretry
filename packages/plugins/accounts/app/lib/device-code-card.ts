/**
 * What a device-code card draws, decided from the daemon's request and nothing else (W3-2). Every word is built here from the
 * daemon's own fields; nothing is taken from a ferret. The one control that approves is NOT here: the owner approves on their
 * phone, at the service. EVERY terminal code is amber (nothing read from a pane can be tied to a source a ferret does not
 * control), so there is NO one-tap button: the card shows the code and the address as text the owner compares and opens
 * themselves, who asked and for what, and says "Not me".
 */
import { viewerClock } from '@ferretry/app';
import type { DeviceCode, DeviceCodeService } from '../../contract/routes/index.ts';

export const DEVICE_CODE_DISMISS_WORDS = 'Not me — stop';

const SERVICE_LABEL: Readonly<Record<DeviceCodeService, string>> = {
  github: 'GitHub',
  aws: 'AWS',
  gcloud: 'Google Cloud',
  azure: 'Azure',
  other: 'an unknown service',
};

const SETTLED_WORDS = {
  finished: 'The program left the terminal. Check its result there.',
  expired: 'The code ran out of time.',
  dismissed: 'You stopped this sign-in.',
} as const;

export interface DeviceCodeCardModel {
  /** "AWS sign-in" */
  readonly title: string;
  /** "marlow ran aws in terminal dev." (or "a program that is not proved" when the kernel proved none) */
  readonly who: string;
  /** "To sign in as Prod AWS, the terminal showed this address:" */
  readonly what: string;
  /** The address as plain text (never a link): "device.sso.us-east-1.amazonaws.com" or with its path. */
  readonly address: string;
  readonly code: string;
  /** The amber warning, in words, while the request is live: every terminal code needs the owner's own check. */
  readonly warning?: string;
  readonly asked: string;
  readonly settled?: string;
  readonly canDismiss: boolean;
}

const WARNING = {
  host: 'This address is not one Ferretry knows for any service. Do not enter this code unless you started this sign-in yourself and trust the address.',
  program:
    'Ferretry cannot prove who printed this code: any program of the ferret’s account can write to a terminal. Check that the address is the service’s own and approve only if you asked for this sign-in.',
  several:
    'The terminal showed more than one code or address, so Ferretry cannot tell which one the program printed. Approve only if you asked for this sign-in and the code and address match what you expect.',
} as const;

export function deviceCodeCardModel(request: DeviceCode, now: number = Date.now()): DeviceCodeCardModel {
  const label = SERVICE_LABEL[request.service];
  const live = request.state === 'waiting' && now < Date.parse(request.expiresAt);
  const program = request.program === undefined ? 'a program that is not proved' : request.program;
  const account = request.account === undefined ? '' : ` as ${request.account.label}`;
  return {
    title: request.service === 'other' ? 'Unknown service sign-in' : `${label} sign-in`,
    who: `${request.agentName} ran ${program} in terminal ${request.terminal}.`,
    what: `To sign in${account}, the terminal showed this address:`,
    address: `${request.host}${request.path === '/' ? '' : request.path}`,
    code: request.code,
    ...(live ? { warning: WARNING[request.amber] } : {}),
    asked: `Asked ${viewerClock(request.raisedAt)}`,
    ...(request.state === 'waiting'
      ? now < Date.parse(request.expiresAt)
        ? {}
        : { settled: SETTLED_WORDS.expired }
      : { settled: SETTLED_WORDS[request.state] }),
    canDismiss: live,
  };
}
