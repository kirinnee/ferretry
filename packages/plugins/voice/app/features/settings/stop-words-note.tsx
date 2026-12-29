/**
 * The model that hears "stop" at once is not on the machine: said beside the speech engine, with a way to get it. The stream works
 * without it and nobody would notice, so silence here would mean that a machine lacks it for good.
 */
import { AlertTriangle, Download } from 'lucide-react';
import type { VoiceStopWords } from '../../../contract/index.ts';

const STILL_WORKS = 'Saying “stop” while a reply plays still works, only a little later.';

/** The sentence of each state that is not a download; `moved` names no next step of the person's, for there is none. */
const WORDS: Record<Exclude<VoiceStopWords['state'], 'downloading'>, (machine: string) => string> = {
  missing: machine => `The model that hears “stop” at once is not on ${machine} yet. ${STILL_WORKS}`,
  failed: () =>
    `The model that hears “stop” at once could not be downloaded. ${STILL_WORKS} Check this machine’s internet and try again.`,
  moved: () =>
    `The model that hears “stop” at once could not be downloaded: the place it comes from has moved. An update of Ferretry will bring it. ${STILL_WORKS}`,
  no_disk: machine =>
    `The model that hears “stop” at once could not be downloaded: there is too little free space on ${machine}. ${STILL_WORKS} Free some space and try again.`,
};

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
          : WORDS[state](machine)}
      </p>
      {state !== 'moved' && (
        <div className="fy-vs-field">
          {state === 'downloading' ? (
            <button type="button" className="kt-btn" onClick={onRecheck}>
              Check again
            </button>
          ) : (
            <button type="button" className="kt-btn" disabled={busy} onClick={onFetch} data-voice-stop-words-fetch="">
              <Download size={14} aria-hidden="true" />{' '}
              {state === 'missing' ? `Download (${Math.round(stopWords.sizeBytes / 1_000_000)} MB)` : 'Try again'}
            </button>
          )}
        </div>
      )}
    </>
  );
}
