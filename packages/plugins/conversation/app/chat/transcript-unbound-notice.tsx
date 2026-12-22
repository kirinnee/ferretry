/**
 * The workspace's answer when the daemon can prove NO transcript is this session's own.
 *
 * That is not a passing read failure. Chat cannot fill, a turn cannot be seen to end, and no send can
 * ever be confirmed — while the agent may be working perfectly well in its terminal. Said as a bare
 * error line it read like a glitch, and the reader's only visible move was "send again", which types
 * a second copy into an agent that already has the first. So this says what is and is not known, and
 * offers the two things that can change it:
 *
 *   * CHECK AGAIN — a fresh read. The daemon discovers the transcript on demand, so one that has just
 *     been written is bound by this look.
 *   * RESTART CLI — behind a confirmation, because for a session with no proven transcript there is
 *     no conversation the daemon can name to resume: the agent comes back in a new one.
 *
 * ONE LINE (owner, 2026-12-20: "notices take too much space"): a short sentence, ⓘ and Check again on one row; what is and
 * is not known, the restart and a failed read's own sentence sit behind the ⓘ tap, so the page loses a line, not a card.
 */

import { Button } from '@ferretry/app/ui';
import { Info } from 'lucide-react';
import { useRef, useState } from 'react';

export interface TranscriptUnboundNoticeProps {
  readonly onCheckAgain: () => void;
  /** Absent when this viewer may not restart the session. */
  readonly onRestart?: () => Promise<void>;
  /** The page's own read failure, said here (behind the ⓘ) instead of on a line of its own; absent when the read worked. */
  readonly issue?: string | null;
}

export const TRANSCRIPT_UNBOUND_SHORT = 'No transcript found for this chat';

export const TRANSCRIPT_UNBOUND_COPY =
  'Ferretry can’t find a transcript it can prove belongs to this session, so Chat stays empty and messages show as “Not sure it arrived” — even if the agent answered. The Console tab shows what the agent actually has.';

export const TRANSCRIPT_UNBOUND_RESTART_COPY =
  'Restarting starts the CLI with a transcript Ferretry can read. Its current conversation can’t be resumed, because Ferretry can’t prove which one it was.';

export function TranscriptUnboundNotice({ onCheckAgain, onRestart, issue = null }: TranscriptUnboundNoticeProps) {
  const held = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const restart = async (): Promise<void> => {
    if (onRestart === undefined || held.current) return;
    held.current = true;
    setRestarting(true);
    setFailed(null);
    try {
      await onRestart();
    } catch (reason) {
      setFailed(reason instanceof Error ? reason.message : String(reason));
    } finally {
      held.current = false;
      setRestarting(false);
    }
  };

  return (
    <section
      aria-label="Transcript not found"
      className="mx-3 my-1 flex items-start gap-2 rounded-panel border border-warn-border bg-warn-bg px-panel py-1 text-meta text-warn"
      data-transcript-unbound=""
    >
      <details className="group min-w-0 flex-1">
        <summary
          aria-label={`${TRANSCRIPT_UNBOUND_SHORT}. Details`}
          className="flex min-h-[28px] cursor-pointer select-none items-center gap-1.5 truncate group-open:whitespace-normal"
          data-transcript-unbound-summary=""
        >
          <Info aria-hidden="true" className="shrink-0" size={14} />
          <span className="truncate group-open:whitespace-normal">{TRANSCRIPT_UNBOUND_SHORT}</span>
        </summary>
        <p className="mb-0 mt-1">{TRANSCRIPT_UNBOUND_COPY}</p>
        {issue === null ? null : (
          <p className="mb-0 mt-1" data-session-issue="">
            {issue}
          </p>
        )}
        {onRestart === undefined ? null : (
          <details className="min-w-0">
            <summary className="mt-1 w-fit cursor-pointer select-none rounded-sm px-1.5 py-1 font-medium hover:bg-surface">
              Restart CLI…
            </summary>
            <p className="mb-0 mt-1">{TRANSCRIPT_UNBOUND_RESTART_COPY}</p>
            <div className="mt-1.5">
              <Button
                busy={restarting}
                busyLabel="restarting…"
                size="sm"
                disabled={restarting}
                onClick={() => void restart()}
                type="button"
                variant="secondary"
              >
                Restart
              </Button>
            </div>
          </details>
        )}
        {failed !== null ? (
          <p className="mb-0 mt-1.5 text-err" role="alert">
            The restart did not go through — {failed.trim() || 'try again from Actions › Restart CLI.'}
          </p>
        ) : null}
      </details>
      <Button onClick={onCheckAgain} size="sm" type="button" variant="secondary">
        Check again
      </Button>
    </section>
  );
}
