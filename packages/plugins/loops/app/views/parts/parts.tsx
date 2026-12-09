/** SMALL SHARED VIEWS: the state chip, a budget bar, the loading / empty / error lines and the "waits for your OK" banner. */
import { Badge } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import type { Refusal } from '../../lib/loops-client.ts';
import type { Tone } from '../../lib/vm-list.ts';
import type { BarView } from '../../lib/vm-loop.ts';

export const Chip = ({ chip }: { readonly chip: { readonly label: string; readonly tone: Tone } }) => (
  <Badge tone={chip.tone}>{chip.label}</Badge>
);

export const Bar = ({ bar }: { readonly bar: BarView }) => (
  <div className="fy-loops-bar" data-tone={bar.tone}>
    <div className="fy-loops-bar__line">
      <span>{bar.label}</span>
      <span>{bar.used}</span>
    </div>
    <div
      className="fy-loops-bar__track"
      role="progressbar"
      aria-label={bar.label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(bar.fraction === null ? {} : { 'aria-valuenow': Math.round(bar.fraction * 100) })}
    >
      <span style={{ width: `${String(Math.round((bar.fraction ?? 0) * 100))}%` }} />
    </div>
    <small>Set by {bar.setBy}</small>
  </div>
);

export const Loading = ({ what }: { readonly what: string }) => (
  <p className="fy-loops-note" role="status">
    Loading {what}…
  </p>
);

export const Empty = ({ children }: { readonly children: ReactNode }) => <p className="fy-loops-note">{children}</p>;

/** A read that failed with nothing held to draw: what the machine said, and a way to ask again. */
export const Failed = ({ refusal, retry }: { readonly refusal: Refusal; readonly retry: () => void }) => (
  <div className="fy-loops-note" role="alert">
    <p>{refusal.status === 0 ? 'Could not reach this machine.' : refusal.message}</p>
    <button type="button" className="fy-loops-link" onClick={retry}>
      Try again
    </button>
  </div>
);

/** What is drawn from this device's copy while the machine is asked, or after it could not be. */
export const HeldNote = ({ held, refusal }: { readonly held: boolean; readonly refusal: Refusal | undefined }) =>
  refusal !== undefined ? (
    <p className="fy-loops-note" role="status">
      Showing the last copy on this device — the machine did not answer.
    </p>
  ) : held ? (
    <p className="fy-loops-note" role="status">
      Updating…
    </p>
  ) : null;

/** A change the machine is holding for you: it is NOT applied, the screen still shows what is in effect. */
export const Waiting = ({ sentences }: { readonly sentences: readonly string[] }) => (
  <div className="fy-loops-waiting" role="status">
    <strong>Waits for your OK</strong>
    <ul>
      {sentences.map(sentence => (
        <li key={sentence}>{sentence}</li>
      ))}
    </ul>
  </div>
);
