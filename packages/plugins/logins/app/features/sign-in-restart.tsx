/**
 * The pieces both harnesses' sign-in panels share: the notes and the restart for a sign-in already running, the link, and the answers under the paste field.
 *
 * A credential has one sign-in at a time, so starting one that is already running PICKS IT UP: the
 * daemon answers with it, marked `resumed`, and the panel says so in plain words instead of showing an
 * error. "Start over" is the way out when that sign-in is the wrong one — a link that went stale, a code
 * typed on a phone that is now off — and it ends it and starts afresh in one press. On a Codex sign-in
 * it also clears a leftover Codex sign-in off the machine's callback port, and names anything else
 * holding that port rather than stopping it.
 */

import type { HarnessLoginFlow } from '../../contract/index.ts';
import { RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, type ClipboardWriter, SignInLine, type WindowOpener } from '../ui.ts';

/** Said when a start picked up a sign-in already running for this login. */
const RESUMED_SENTENCE = 'You started this sign-in earlier, so it carries on from where you left it.';

export function ResumedNote({ flow }: { readonly flow: HarnessLoginFlow | null }) {
  if (flow?.resumed !== true || flow.state === 'complete' || flow.state === 'failed') return null;
  return (
    <p className="m-0 text-ui leading-base text-muted" role="status" data-sign-in-resumed="">
      {RESUMED_SENTENCE}
    </p>
  );
}

/** An alternative to the running sign-in, so outlined — never the filled main action. */
export function StartOverButton({
  onStartOver,
  busy,
}: {
  readonly onStartOver: (() => void) | undefined;
  readonly busy: boolean;
}) {
  if (onStartOver === undefined) return null;
  return (
    <Button type="button" variant="quiet" onClick={onStartOver} disabled={busy} data-sign-in-start-over="">
      <RotateCcw size={16} aria-hidden="true" />
      Start over
    </Button>
  );
}

/**
 * What the link of a running sign-in needs from the screen that holds it (`LoginSignIn`): the way to make a new link, whether this
 * one was opened, the end the daemon gave it. The panels hand it on to the shared line; they hold none of it themselves.
 */
export interface LinkLife {
  /** Ends the running sign-in and starts a new one over it; answers its link, or nothing when it could not. */
  readonly renew: () => Promise<string | undefined>;
  /** The link of THIS sign-in was opened or copied. */
  readonly opened: boolean;
  readonly onOpened: () => void;
  /** The daemon ended the sign-in before anybody used it, or its end passed. */
  readonly expired: boolean;
  /** The instant the daemon ends it (ms); absent: alive until the daemon says it ended. */
  readonly expiresAt?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly open?: WindowOpener | undefined;
}

/** What a panel shown on its own (a test, a preview) uses: nothing opens, nothing renews. */
export const NO_LIFE: LinkLife = {
  renew: async () => undefined,
  opened: false,
  onOpened: () => undefined,
  expired: false,
};

/** The line of a sign-in with a link: Open and Copy link as buttons in the line, the same for every tool. */
export function LinkLine({
  tool,
  words,
  url,
  life,
  copy,
  refusal,
  onRetry,
}: {
  readonly tool: string;
  readonly words: ReactNode;
  /** Absent while the sign-in is being prepared: both buttons are busy. */
  readonly url: string | undefined;
  readonly life: LinkLife;
  readonly copy: ClipboardWriter;
  readonly refusal?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  return (
    <SignInLine
      tool={tool}
      words={words}
      url={url}
      expired={life.expired}
      {...(life.expiresAt === undefined ? {} : { expiresAt: life.expiresAt })}
      {...(life.now === undefined ? {} : { now: life.now })}
      {...(life.open === undefined ? {} : { open: life.open })}
      renew={life.renew}
      opened={life.opened}
      onOpened={life.onOpened}
      copy={copy}
      refusal={refusal}
      {...(onRetry === undefined ? {} : { onRetry })}
    />
  );
}

/** Start over and Cancel under a field: the quiet ways out, never the way on (that is the page's Next). */
export function WayOut({
  busy,
  onStartOver,
  onCancel,
  extra,
  lead,
}: {
  readonly busy: boolean;
  readonly onStartOver: (() => void) | undefined;
  /** Absent in the setup: Back is the way out there. */
  readonly onCancel: (() => void) | undefined;
  /** One more quiet button in the same row (the setup page's "Use a key instead"). */
  readonly extra?: ReactNode;
  /** A quiet control that stands FIRST in the same row, at the same height and gap (the device code's "Why"). */
  readonly lead?: ReactNode;
}) {
  if (onStartOver === undefined && onCancel === undefined && extra === undefined && lead === undefined) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-sign-in-secondary="">
      {lead}
      <StartOverButton onStartOver={onStartOver} busy={busy} />
      {extra}
      {onCancel === undefined ? null : (
        <Button type="button" variant="quiet" onClick={onCancel} disabled={busy} data-sign-in-cancel="">
          Cancel
        </Button>
      )}
    </div>
  );
}
