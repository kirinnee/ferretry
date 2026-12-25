/**
 * `ferret.toolbar` › `status` — how this ferret is doing, as a shape and a word. A parked ferret says what it waits
 * for. (Whose turn it is belongs to Conversation's turn watcher, which draws it in its own `ferret.toolbar` panel beside
 * this one; the ferret record carries no turn.)
 */

import { daemonOfClient } from '@ferretry/app';
import { pageLines } from '@ferretry/app/ui';
import { Play, Square } from 'lucide-react';
import { useState } from 'react';
import type { FerretSummary } from '../../../contract/index.ts';
import { displayCallsign } from '../../lib/callsign.ts';
import type { FerretsClient } from '../../lib/client.ts';
import { StatusMark, statusMark } from '../../lib/status-mark.tsx';
import { answersRefused, useChangeAuthority } from '../../ui.ts';
import { resumeFerret, stopFerret } from './ferret-operations.ts';
import { reviveOffer } from './revive-offer.ts';

/** The word for a mark: its class and detail, the person's words rather than the daemon's. */
const statusWord = (ferret: FerretSummary): string => {
  const info = statusMark(ferret);
  const [, detail] = info.label.split(' — ');
  return detail ?? info.label;
};

/**
 * A phone's one toolbar line keeps the status as a shape, its word for screen readers only — except at the prompt: "Your turn"
 * is the one word the owner scans for, and it is drawn nowhere else (Conversation's turn panel says Working / Needs you, never
 * this), so it stays visible there and is still drawn once.
 */
const wordShown = (ferret: FerretSummary, compact: boolean): boolean => {
  if (!compact) return true;
  const info = statusMark(ferret);
  return info.klass === 'waiting' && info.tone === 'ok';
};

export function FerretStatus({ ferret, compact }: { readonly ferret: FerretSummary; readonly compact: boolean }) {
  return (
    <span
      className="fy-ferret-status"
      data-ferret-state={ferret.state}
      data-ferret-status={statusMark(ferret).klass}
      title={statusMark(ferret).label}
    >
      <StatusMark ferret={ferret} />
      <span className={wordShown(ferret, compact) ? 'fy-ferret-status__word' : 'sr-only'}>{statusWord(ferret)}</span>
    </span>
  );
}

/**
 * START / STOP, WHERE THE STATE IS SAID: a stopped ferret that can come back shows a visible Resume beside "Stopped", and a
 * running one a quiet Stop (two steps: Stop, then "Yes, stop" — the same consequence the Actions menu's confirm names). The
 * menu keeps every act, and what came of one is the page's own line; this is only the owner's first reach for the two they look for ("where do I start/stop it?"). Whether
 * a button shows is the ONE rule the menu uses ({@link reviveOffer}); the daemon still decides who may.
 */
export function FerretLifecycle({
  client,
  ferret,
  reload,
  canControl = true,
  compact = false,
}: {
  readonly client: FerretsClient;
  readonly ferret: FerretSummary;
  readonly reload: () => Promise<unknown>;
  readonly canControl?: boolean;
  /** A phone's one scrolling toolbar line has no room for a second button: Resume stays (a stopped ferret needs it), Stop is the menu's. */
  readonly compact?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // A limited device (reads and chats) is offered neither Stop nor Resume.
  const limited = answersRefused(useChangeAuthority(client));
  const mayChange = canControl && !limited;
  const resumable = reviveOffer(ferret, mayChange).offered;
  const stoppable = mayChange && !compact && ferret.state !== 'stopped';
  if (!resumable && !stoppable) return null;

  const run = (work: () => Promise<void | { readonly notice?: string }>, what: 'Resume' | 'Stop'): void => {
    const about = { daemon: daemonOfClient(client), ferret: ferret.id, act: what.toLowerCase() };
    setBusy(true);
    pageLines.drop(about);
    void work()
      .then(answer => {
        if (answer?.notice !== undefined)
          pageLines.say(about, {
            kind: 'answer',
            name: displayCallsign(ferret.name) || ferret.id,
            says: `: ${answer.notice}`,
          });
        return reload();
      })
      .catch((reason: unknown) =>
        pageLines.say(about, {
          kind: 'refused',
          name: displayCallsign(ferret.name) || ferret.id,
          says: ` was not ${what === 'Stop' ? 'stopped' : 'resumed'}: ${reason instanceof Error ? reason.message : String(reason)}`,
        }),
      )
      .finally(() => {
        setBusy(false);
        setAsking(false);
      });
  };

  return (
    <span className="fy-ferret-lifecycle" data-ferret-lifecycle="">
      {resumable ? (
        <button
          className="fy-ferret-lifecycle__btn fy-ferret-lifecycle__btn--start"
          data-ferret-start=""
          disabled={busy}
          onClick={() => run(() => resumeFerret(client, ferret.id), 'Resume')}
          title={reviveOffer(ferret, mayChange).reason}
          type="button"
        >
          <Play aria-hidden="true" size={14} />
          Resume
        </button>
      ) : asking ? (
        <>
          <button
            className="fy-ferret-lifecycle__btn fy-ferret-lifecycle__btn--danger"
            data-ferret-stop-confirm=""
            disabled={busy}
            onClick={() => run(() => stopFerret(client, ferret.id), 'Stop')}
            title="The CLI exits; the transcript stays."
            type="button"
          >
            Yes, stop
          </button>
          <button className="fy-ferret-lifecycle__btn" onClick={() => setAsking(false)} type="button">
            Keep running
          </button>
        </>
      ) : (
        <button
          className="fy-ferret-lifecycle__btn"
          data-ferret-stop=""
          onClick={() => setAsking(true)}
          title="Stop this ferret: the CLI exits, the transcript stays."
          type="button"
        >
          <Square aria-hidden="true" size={12} />
          Stop
        </button>
      )}
    </span>
  );
}
