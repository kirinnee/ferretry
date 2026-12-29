/**
 * ONE PRESS TO THE FAST VOICE (owner order via lori, 2026-12-25): a computer that fell to the slow engine for hearing or for the
 * reply voice stays slow until "Switch to the fast voice" is pressed in Settings, once for each, and nobody should have to find
 * that. This is the ONE press for both: the row on top of Settings › Voice › Voice mode, and the notice above the composer on the
 * first Talk. It adds no contract field: it reads the two views that exist (`GET /v1/voice/engine`, `GET /v1/voice/reply-voice`) and
 * presses their two install routes. Nothing is downloaded without that press.
 *
 * WHAT AN INSTALL DOES TO A RUNNING CALL (read in `daemon/lib/engine/engine.ts`: `unloadWhenFree`): the files download while the call
 * goes on, and at the end the loaded engine is let go once no turn holds it, so the next turn loads the fast one. The honest words are
 * therefore: the call goes on, and hearing pauses for a moment when the switch finishes. A part that cannot switch keeps working the
 * slow way (a failed Install leaves the machine ready and says so in the runtime sentence).
 */
import { Check, Zap } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type { ReplyVoiceView, VoiceEngineView } from '../../../contract/index.ts';
import { VOICE_FAST_OFFER_STORAGE_KEY } from '../../lib/storage-names.ts';
import { apiClientOver, type VoicePluginClient } from '../../shell-voice.ts';
import { useInstallPoll } from './use-install-poll.ts';
import {
  installReplyVoice,
  installVoiceEngine,
  readReplyVoice,
  readVoiceEngine,
  type VoiceEngineClient,
} from './voice-engine-api.ts';
import { WAITS_FOR_MEMORY } from './install-words.ts';

const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;

type PartView = Pick<VoiceEngineView | ReplyVoiceView, 'state' | 'runtime' | 'doneBytes' | 'sizeBytes' | 'waiting'>;

/** The bytes a press would download for this part, when it runs the slow engine only because it was installed that way. */
const slowBytesOf = (view: PartView | null): number | undefined =>
  view?.state === 'ready' && view.runtime?.kind === 'wasm' ? view.runtime.upgradeBytes : undefined;

export interface FastVoiceFacts {
  /** What the press downloads: each part that is slow now. */
  readonly engineBytes: number | undefined;
  readonly replyBytes: number | undefined;
  readonly totalBytes: number;
  /** A part is downloading now (whatever pressed it). */
  readonly downloading: boolean;
  /** A part is saved and its test waits for memory. */
  readonly waiting: boolean;
  readonly doneBytes: number;
  readonly sizeBytes: number;
}

export const fastVoiceOf = (engine: PartView | null, reply: PartView | null): FastVoiceFacts => {
  const engineBytes = slowBytesOf(engine);
  const replyBytes = slowBytesOf(reply);
  const parts = [engine, reply].filter((view): view is PartView => view?.state === 'installing');
  return {
    engineBytes,
    replyBytes,
    totalBytes: (engineBytes ?? 0) + (replyBytes ?? 0),
    downloading: parts.length > 0,
    waiting: parts.some(view => view.waiting === true),
    doneBytes: parts.reduce((sum, view) => sum + view.doneBytes, 0),
    sizeBytes: parts.reduce((sum, view) => sum + view.sizeBytes, 0),
  };
};

const SLOW_SENTENCE = 'This computer uses the slow voice.';
const switchSentence = (bytes: number): string => `${SLOW_SENTENCE} The fast one is much faster (${megabytes(bytes)}).`;

/** What the person may need to know after a press: the part that did not switch, in plain words. The slow one keeps working. */
const FAILED_SENTENCE = 'Could not switch. The slow voice keeps working.';
const failureWords = (engine: PartView | null, reply: PartView | null): string | null => {
  const notSwitched = (view: PartView | null): boolean => slowBytesOf(view) !== undefined || view?.state === 'failed';
  if (!notSwitched(engine) && !notSwitched(reply)) return null;
  return FAILED_SENTENCE;
};

interface BodyProps {
  readonly facts: FastVoiceFacts;
  /** The person pressed Switch on this screen and the installs have not all ended. */
  readonly pressed: boolean;
  /** This is the notice of a running call: the words say what happens to the call. */
  readonly inCall?: boolean;
  /** What is still slow after a press that ended, from {@link failureWords}. */
  readonly failure: string | null;
  readonly busy: boolean;
  readonly onSwitch: () => void;
  /** Another button for the same row of buttons (the notice's "Not now"), so the two stand side by side. */
  readonly beside?: ReactNode;
}

/** The sentence, the progress and the one button, for the Settings row and for the notice (so they never say two things). */
function FastVoiceBody({ facts, pressed, inCall = false, failure, busy, onSwitch, beside }: BodyProps) {
  const percent = facts.sizeBytes === 0 ? 0 : Math.min(100, Math.round((facts.doneBytes / facts.sizeBytes) * 100));
  const switching = pressed && facts.downloading;
  const done = pressed && !facts.downloading && failure === null && facts.totalBytes === 0;
  return (
    <>
      <span data-fast-voice-sentence="" role={failure === null ? 'status' : 'alert'}>
        {switching
          ? `${facts.waiting ? WAITS_FOR_MEMORY : `Downloading the fast voice: ${megabytes(facts.doneBytes)} of ${megabytes(facts.sizeBytes)}.`}${inCall ? ' Your call goes on. Hearing pauses for a moment when it switches.' : ''}`
          : done
            ? 'The fast voice is on. It is used from the next sentence.'
            : failure !== null && pressed
              ? failure
              : switchSentence(facts.totalBytes)}
      </span>
      {switching && (
        <div
          aria-label="Downloading the fast voice"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          className="fy-voice-mode-notice__bar"
          data-fast-voice-progress=""
          role="progressbar"
        >
          <div style={{ width: `${percent}%` }} />
        </div>
      )}
      <div className="fy-voice-mode-notice__actions">
        {done ? (
          <Check aria-hidden="true" size={16} />
        ) : switching ? null : (
          <button
            className="kt-btn kt-btn--sm"
            data-fast-voice-switch=""
            data-variant="primary"
            disabled={busy || facts.totalBytes === 0}
            onClick={onSwitch}
            type="button"
          >
            <Zap aria-hidden="true" size={14} />{' '}
            {failure !== null && pressed ? 'Try again' : 'Switch to the fast voice'}
          </button>
        )}
        {beside}
      </div>
    </>
  );
}

/**
 * The row on top of Settings › Voice › Voice mode, driven by that page's own two views and their own install actions, so what it
 * presses is what the two single buttons pressed. Drawn while either part is slow (and can be switched), while a press is
 * downloading, and after it, to say what did not switch. Nothing otherwise.
 */
export function FastVoiceRow({
  engine,
  reply,
  busy,
  installEngine,
  installReply,
}: {
  readonly engine: PartView;
  readonly reply: PartView | null;
  readonly busy: boolean;
  readonly installEngine: () => void;
  readonly installReply: () => void;
}) {
  const facts = fastVoiceOf(engine, reply);
  const [pressed, setPressed] = useState(false);
  // A press that has downloaded and is over: what is still slow did not switch. While the press is out (busy) nothing is judged yet.
  const failure = pressed && !facts.downloading && !busy ? failureWords(engine, reply) : null;
  if (!pressed && facts.totalBytes === 0) return null;
  return (
    <div
      className="fy-vs-field fy-vs-note"
      data-fast-voice=""
      style={{ alignItems: 'stretch', flexDirection: 'column' }}
    >
      <FastVoiceBody
        busy={busy}
        facts={facts}
        failure={failure}
        onSwitch={() => {
          setPressed(true);
          if (facts.engineBytes !== undefined) installEngine();
          if (facts.replyBytes !== undefined) installReply();
        }}
        pressed={pressed}
      />
    </div>
  );
}

/** What the notice keeps: the machine and the size it was put away for, so a new offer (another size, another machine) shows again. */
const dismissedFor = (key: string): boolean => {
  try {
    return globalThis.localStorage?.getItem(VOICE_FAST_OFFER_STORAGE_KEY) === key;
  } catch {
    return false;
  }
};
const putAway = (key: string): void => {
  try {
    globalThis.localStorage?.setItem(VOICE_FAST_OFFER_STORAGE_KEY, key);
  } catch {
    // Denied storage is an ordinary case: "Not now" then holds for this page only.
  }
};

/**
 * THE NOTICE ABOVE THE COMPOSER while a call is on and the machine runs the slow voice: ONE notice with the same one press. The call
 * starts as always; nothing is downloaded until the press. "Not now" puts it away for this computer until something changes (another
 * size to download, or another machine).
 */
export function FastVoiceNotice({ client }: { readonly client: VoicePluginClient }) {
  const api: VoiceEngineClient = useMemo(() => apiClientOver(client), [client]);
  const [engine, setEngine] = useState<VoiceEngineView | null>(null);
  const [reply, setReply] = useState<ReplyVoiceView | null>(null);
  const [pressed, setPressed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  /** How many of the two reads have ended, a failed one included: the notice is judged on both, never on the first to answer. */
  const [ended, setEnded] = useState(0);
  useEffect(() => {
    let current = true;
    const over = (): void => {
      if (current) setEnded(count => count + 1);
    };
    void readVoiceEngine(api).then(view => {
      if (current) setEngine(view);
      over();
    }, over);
    void readReplyVoice(api).then(view => {
      if (current) setReply(view);
      over();
    }, over);
    return () => {
      current = false;
    };
  }, [api]);
  const facts = fastVoiceOf(engine, reply);
  useInstallPoll({ client: api, installing: engine?.state === 'installing', read: readVoiceEngine, apply: setEngine });
  useInstallPoll({ client: api, installing: reply?.state === 'installing', read: readReplyVoice, apply: setReply });
  const key = `${engine?.machine ?? ''}|${facts.totalBytes}`;
  const failure = pressed && !facts.downloading && !busy ? failureWords(engine, reply) : null;
  const press = useCallback(async (): Promise<void> => {
    setPressed(true);
    setBusy(true);
    const work: Promise<void>[] = [];
    if (facts.engineBytes !== undefined) work.push(installVoiceEngine(api).then(setEngine));
    if (facts.replyBytes !== undefined) work.push(installReplyVoice(api).then(setReply));
    // A press that is refused leaves the part slow: the words below say so, and the slow one keeps working.
    await Promise.allSettled(work);
    setBusy(false);
  }, [api, facts.engineBytes, facts.replyBytes]);
  // Not before both reads have ended: the size of one part alone is another size than the one put away, and the notice would flash.
  const showing = pressed || (ended >= 2 && !hidden && facts.totalBytes > 0 && !dismissedFor(key));
  if (!showing) return null;
  return (
    <div className="fy-voice-mode-notice fy-voice-mode-notice--offer" data-fast-voice-notice="">
      <FastVoiceBody
        busy={busy}
        facts={facts}
        failure={failure}
        inCall
        onSwitch={() => void press()}
        pressed={pressed}
        beside={
          pressed && facts.downloading ? null : (
            <button
              className="kt-btn kt-btn--sm"
              data-fast-voice-not-now=""
              onClick={() => {
                putAway(key);
                setHidden(true);
                setPressed(false);
              }}
              type="button"
            >
              {pressed ? 'Dismiss' : 'Not now'}
            </button>
          )
        }
      />
    </div>
  );
}
