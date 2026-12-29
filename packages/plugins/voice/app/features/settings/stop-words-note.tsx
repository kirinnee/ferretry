/**
 * The model that hears "stop" at once is not on the machine: said beside the speech engine, with a way to get it. The stream works
 * without it and nobody would notice, so silence here would mean that a machine lacks it for good.
 */
import { AlertTriangle, Download } from 'lucide-react';
import type { VoiceStopWords } from '../../../contract/index.ts';

const STILL_WORKS = 'Saying “stop” while a reply plays still works, only a little later.';

export function StopWordsNote({
  machine,
  stopWords,
  busy,
  lost,
  onFetch,
  onRecheck,
}: {
  readonly machine: string;
  readonly stopWords: VoiceStopWords;
  readonly busy: boolean;
  /** The machine could not be reached while it was downloading. */
  readonly lost: boolean;
  readonly onFetch: () => void;
  readonly onRecheck: () => void;
}) {
  const { state } = stopWords;
  if (state === 'downloading' && !lost)
    return (
      <p className="fy-vs-note" role="status" data-voice-stop-words="downloading">
        Downloading the model that hears “stop” at once to {machine}.
      </p>
    );
  return (
    <>
      <p
        className="fy-vs-note"
        data-tone="warn"
        data-voice-stop-words={lost ? 'lost' : state}
        role={state === 'missing' ? 'status' : 'alert'}
      >
        <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
        {state === 'downloading'
          ? `Lost touch with ${machine}. The download may still be going there.`
          : state === 'failed'
            ? `The model that hears “stop” at once could not be downloaded. ${STILL_WORKS} Check this machine’s internet and try again.`
            : `The model that hears “stop” at once is not on ${machine} yet. ${STILL_WORKS}`}
      </p>
      <div className="fy-vs-field">
        {state === 'downloading' ? (
          <button type="button" className="kt-btn" onClick={onRecheck}>
            Check again
          </button>
        ) : (
          <button type="button" className="kt-btn" disabled={busy} onClick={onFetch} data-voice-stop-words-fetch="">
            <Download size={14} aria-hidden="true" />{' '}
            {state === 'failed' ? 'Try again' : `Download (${Math.round(stopWords.sizeBytes / 1_000_000)} MB)`}
          </button>
        )}
      </div>
    </>
  );
}
