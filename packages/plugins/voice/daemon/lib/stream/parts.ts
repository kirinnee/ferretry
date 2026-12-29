import type { TailFeed } from '@ferretry/core-ferrets/contract';
import type { Clock, SocketDownstream } from '@ferretry/kernel/contract';
import type { ReplySpeakerApi, SpeakerEmbedder, StreamStart, VoiceEngineApi } from '../../../contract/index.ts';
import type { PrintKeep } from '../speaker/keep.ts';
import type { AnnouncedPart } from './announce.ts';
import type { ContextPart } from './correct.ts';
import type { SendMessage } from './send-now.ts';
import type { KeptEntry } from './kept.ts';
import type { KeywordPort } from './keyword-spotter.ts';
import type { ShortWordsPart } from './lone-turns.ts';
import type { CallWhere } from './end-log.ts';
import type { CodecPort } from './opus.ts';

/** What the stream needs from the rest of the daemon. Everything outside the audio is a port, so each is faked in tests. */
export interface StreamParts extends ContextPart {
  /** The sound codec of a stream (Opus, in the voice host): opened at the start record, closed when the stream ends. */
  readonly codecs: CodecPort;
  /** The engine's PUBLIC API only: it loads on first use and unloads itself when idle. */
  readonly engine: Pick<VoiceEngineApi, 'openTurn' | 'detectSpeech'>;
  readonly clock: Pick<Clock, 'nowMs' | 'every' | 'after'>;
  readonly downstream: SocketDownstream;
  /** Names this stream inside every send id (`<streamId>-<turn>`, `send-id.ts`). */
  readonly streamId: string;
  /** 16 lowercase hex characters, unguessable. */
  readonly nonce: () => string;
  /** `undefined` when Conversation is not loaded: a chat stream is then refused. */
  readonly send: SendMessage | undefined;
  /** Live `fleet.use`: checked at start, each grant generation, each tick and before every send. */
  readonly mayChat: () => boolean;
  /** The ferret a name or an id means (the same rule a typed send's path uses); `undefined` when none or several do. */
  readonly resolveFerret: (reference: string) => Promise<string | undefined>;
  /** Writes the audit record a typed send leaves, once per message handed over. */
  readonly recordSent: (ferretId: string) => void;
  /** This device's kept words (V-5): keep a cancelled turn's, and read what is kept for a ferret. Without it (a suite) nothing is kept. */
  readonly kept?: {
    readonly keep: (ferretId: string, kept: Pick<KeptEntry, 'streamId' | 'turn' | 'words' | 'session'>) => boolean;
    readonly peek: (ferretId: string) => KeptEntry | undefined;
  };
  /** Takes the one voice chat a ferret may have; `undefined` when another stream holds it. Returns the release. */
  readonly claimFerret: (ferretId: string) => (() => void) | undefined;
  /** Which session each ferret was last told voice mode is on in. Without it (a suite) a reconnect carries the marker again. */
  readonly announced?: AnnouncedPart;
  /** Machine reply voice: an asking stream gets `absent` without it (a suite); other streams never touch it. */
  readonly reply?: ReplySpeakerApi | undefined;
  /** The ferrets' Tail records (V-3): a machine-voice chat stream speaks its ferret's lines from them; `undefined` until Ferrets provides the feed. */
  readonly tail?: TailFeed | undefined;
  /** The machine's speaker embedder (speaker lock); absent in a suite and on a machine without one. */
  readonly speaker?: SpeakerEmbedder;
  /** The speaker print kept across reopens of one voice-mode session (this device's); absent in a suite. */
  readonly prints?: PrintKeep;
  /** Opens this stream's keyword spotter (`undefined`: off, or this machine has none). Absent in a suite. */
  readonly spotter?: () => Promise<KeywordPort | undefined>;
  /** What a turn that is only a noise is judged by; absent in a suite, where every turn is sent. */
  readonly shortWords?: ShortWordsPart | undefined;
  /** Where the call runs, for the line of counts at its end (`end-log.ts`): the way it arrived and the machine's processors. */
  readonly where?: CallWhere | undefined;
  /** Called once when the start record was read: what the stream is for. */
  readonly onStart?: (purpose: StreamStart['purpose']) => void;
  /** Called once when the stream is over, whatever ended it. */
  readonly onEnd: () => void;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}
