import { z } from 'zod';
import { NonNegativeFiniteSchema } from '@ferretry/std';
import type { TinyLanguage } from './tiny.ts';

/**
 * The machine speech engine: the speech-to-text and voice detection voice mode runs on the daemon's own host (design
 * `docs/design/voice-modes.md` §2; owner decision O2: the sherpa-onnx WebAssembly runtime first, in a worker thread).
 *
 * NOTHING SECRET AND NOTHING SPOKEN TRAVELS ON THIS WIRE: a state, a size, counters and one fixed sentence. Audio
 * reaches the engine only through the daemon port ({@link VoiceEngineApi.transcribe}), never through a route.
 */

/** `not_installed` → `installing` → `ready` (or `failed`, which says why and can be retried). */
export const VoiceEngineStateSchema = z.enum(['not_installed', 'installing', 'ready', 'failed']);
export type VoiceEngineState = z.infer<typeof VoiceEngineStateSchema>;

/** Why an install or a load stopped. `hash_mismatch` is a download that is not the pinned file: nothing of it is kept. */
export const VoiceEngineFailureCodeSchema = z.enum([
  'download_failed',
  'hash_mismatch',
  'write_failed',
  'no_disk',
  'no_memory',
  'load_failed',
  // The person stopped the Install themselves: not a fault, and it leaves nothing half-saved.
  'cancelled',
]);
export type VoiceEngineFailureCode = z.infer<typeof VoiceEngineFailureCodeSchema>;

/**
 * WHICH ENGINE RUNS THE FILES, in words a person reads (owner decision O2: WebAssembly first, native when measured too
 * slow; the measurement is in `docs/design/voice-modes.md`). `google` is Google's AudioTranscriber (`libmediapipe`) on its Parakeet
 * model, streaming, fetched at Install; `native` is sherpa-onnx's own compiled library and `wasm` the slower built-in engine,
 * the fallbacks for a machine that cannot run Google's. `tiny` is TinyASR (`tiny.ts`); only a page that asked ({@link VOICE_TINY_QUERY}) is told
 * that word, any other reads `native`. Never anything spoken or heard: a kind, a thread count and one fixed sentence.
 */
export const VoiceRuntimeSchema = z.strictObject({
  kind: z.enum(['google', 'native', 'wasm', 'tiny']),
  /**
   * The threads the engine decodes with (1 for the built-in engine, which has no more to give). Absent for Google's engine, whose
   * library sizes its own pool and has no setting for it: no number is claimed that nothing sets.
   */
  threads: z.number().int().positive().optional(),
  /** One quiet, plain sentence: what runs. No library name, no path, no error text (those are `detail`). */
  sentence: z.string().min(1).max(400),
  /** The raw reason behind the sentence (why another engine took over, what stopped it), for the (i) and the log, never for the line. */
  detail: z.string().min(1).max(600).optional(),
  /**
   * Present when this machine runs the slower engine only because it was installed that way (no native engine was ever
   * tried): the bytes Install would download to switch. Absent when native is running or has already failed here.
   */
  upgradeBytes: z.number().int().positive().optional(),
});
export type VoiceRuntime = z.infer<typeof VoiceRuntimeSchema>;

/**
 * The query a page adds to every request that answers with an engine or reply voice view when it understands the fields an older
 * page does not (`detail`, `measured`): `?detail=1`. Without it the answer holds none of them (the schemas are strict).
 */
export const VOICE_DETAIL_QUERY = 'detail';
/** A page asks for `tooSlow` in the reply voice view with it: the pages before it already ask for {@link VOICE_DETAIL_QUERY}. */
export const VOICE_PACE_QUERY = 'pace';
/** A page that knows the `stopWords` field asks for it (`?stopWords=1`): the pages before it know `detail` and refuse an answer with this one. */
export const VOICE_STOP_WORDS_QUERY = 'stopWords';
/** The same for the `waiting` field of both views (`?waiting=1`). */
export const VOICE_WAITING_QUERY = 'waiting';
/**
 * A page that knows TinyASR says so (`?tiny=1`) and gets its runtime kind, all the machine's models to choose from, and `lighter`. With it goes
 * the language that page's person speaks (`?language=de`, one of `TinyLanguageSchema`, or `other`): the view and an Install are about the model for THAT language.
 * Absent is English; `other` is a language TinyASR does not have (see `VoiceEngineView.lighter`).
 */
export const VOICE_TINY_QUERY = 'tiny';
export const VOICE_LANGUAGE_QUERY = 'language';

/**
 * The model that hears "stop" at once while a reply plays (the keyword spotter), when it is NOT on this machine and could be: still
 * being downloaded, not there yet, or why its last download did not end: `failed` (no answer, or a broken one: worth another try), `moved`
 * (the place it comes from is not where this build looks: only an update helps), `no_disk`. Absent: it is there, or this machine never uses it.
 */
export const VoiceStopWordsSchema = z.strictObject({
  state: z.enum(['downloading', 'missing', 'failed', 'moved', 'no_disk']),
  sizeBytes: z.number().int().positive(),
});
export type VoiceStopWords = z.infer<typeof VoiceStopWordsSchema>;

/** Why an install or a load stopped: a plain sentence saying what to do, and the raw reason behind it for the (i). */
export const VoiceFailureSchema = z.strictObject({
  code: VoiceEngineFailureCodeSchema,
  sentence: z.string().min(1).max(400),
  detail: z.string().min(1).max(600).optional(),
});
export type VoiceFailure = z.infer<typeof VoiceFailureSchema>;

/** One self-test: the model loaded and decoded one second of silence. */
export const VoiceEngineSelfTestSchema = z.strictObject({
  loadMs: NonNegativeFiniteSchema,
  decodeMs: NonNegativeFiniteSchema,
  /** The speech runtime's own memory once the models are loaded, in MiB (a worker thread cannot see its own share of the process). */
  memoryMb: NonNegativeFiniteSchema,
});
export type VoiceEngineSelfTest = z.infer<typeof VoiceEngineSelfTestSchema>;

/** Google's one engine with the larger Parakeet model (`google`) or the smaller one (`google-small`). */
export const VoiceGoogleChoiceSchema = z.enum(['google', 'google-small']);
export type VoiceGoogleChoice = z.infer<typeof VoiceGoogleChoiceSchema>;

/**
 * WHAT TURNS SPEECH INTO WORDS ON THE MACHINE, when a person picked it; nothing else ever writes it. Stored as `machineEngine` in voice.yaml:
 * TinyASR (`tiny`), the fast listening (`fast`: Parakeet on the native library, or the slower built-in engine where there is none), or one of
 * Google's. Absent, nothing was picked: a fresh machine takes TinyASR, one with another engine on disk keeps that until its person asks for the
 * lighter one.
 */
export const VoiceMachineEngineSchema = z.enum(['tiny', 'fast', 'google', 'google-small']);
export type VoiceMachineEngine = z.infer<typeof VoiceMachineEngineSchema>;

/** The models this machine can run, when there is more than one: what is picked now (or what runs, when nothing was), and each in one plain line. */
export const VoiceEngineChoiceSchema = z.strictObject({
  selected: VoiceMachineEngineSchema,
  options: z
    .array(
      z.strictObject({
        id: VoiceMachineEngineSchema,
        label: z.string().min(1).max(60),
        /** One plain line to choose by: the download, the memory and how accurate, in words. */
        description: z.string().min(1).max(300),
        /** The measured numbers behind that line (word errors, memory, where they were measured), shown behind the (i). */
        measured: z.string().min(1).max(400).optional(),
        /** The model's credit and licence, and who built this file (CC-BY-4.0 asks for it), shown with the option. */
        credit: z.string().min(1).max(400),
        /** This model's own download, in bytes (the library is shared). */
        sizeBytes: z.number().int().positive(),
      }),
    )
    .min(2),
});
export type VoiceEngineChoice = z.infer<typeof VoiceEngineChoiceSchema>;

export const VoiceEngineViewSchema = z.strictObject({
  state: VoiceEngineStateSchema,
  /** What this machine is called, for "Install on <machine>". */
  machine: z.string().min(1).max(100),
  /** What it is, in words a person reads. */
  label: z.string().min(1).max(200),
  /** Everything Install downloads, in bytes (the number the button shows). */
  sizeBytes: z.number().int().nonnegative(),
  /** Bytes already downloaded and checked against their pinned hash. */
  doneBytes: z.number().int().nonnegative(),
  /** Whether the models are in memory now. They are unloaded after ten idle minutes, or one minute after the last call. */
  loaded: z.boolean(),
  /**
   * An Install that tests its engine and waits, a minute at most, for the memory another part of voice holds: both do not fit at once here.
   * Only to a page that asked ({@link VOICE_WAITING_QUERY}).
   */
  waiting: z.boolean().optional(),
  failure: VoiceFailureSchema.optional(),
  selfTest: VoiceEngineSelfTestSchema.optional(),
  /** Which engine runs the models; present once they are installed. */
  runtime: VoiceRuntimeSchema.optional(),
  /** Present when this machine can run more than one model. A page that did not ask ({@link VOICE_TINY_QUERY}) gets Google's two alone, where they are offered. */
  choice: VoiceEngineChoiceSchema.optional(),
  /**
   * TinyASR is not here yet for this page's language, nobody picked another engine, and one is installed that goes on working: Install would add the
   * lighter one, and `sizeBytes` is what is really missing on this machine. Only to a page that asked ({@link VOICE_TINY_QUERY}).
   * `noLanguage`: TinyASR does not have that language, so the engine that is here stays; there is nothing to download.
   */
  lighter: z
    .union([
      z.strictObject({ sizeBytes: z.number().int().positive() }),
      z.strictObject({ noLanguage: z.literal(true) }),
    ])
    .optional(),
  /**
   * The speaker recognition model that is fetched beside the native engine: Install's `sizeBytes` already counts it, Remove deletes it,
   * and its credit and licence (CC-BY-4.0 asks for it) are shown wherever it is named. Present only while the native engine is the plan.
   */
  speaker: z
    .strictObject({
      label: z.string().min(1).max(200),
      sizeBytes: z.number().int().positive(),
      notice: z.string().min(1).max(1200),
    })
    .optional(),
  /** Only to a page that asked ({@link VOICE_STOP_WORDS_QUERY}), and only while speech is ready. */
  stopWords: VoiceStopWordsSchema.optional(),
});
export type VoiceEngineView = z.infer<typeof VoiceEngineViewSchema>;

/** One word a decode heard and when, in ms from the start of the audio it was given (the engine's own token times). */
export interface HeardWord {
  readonly text: string;
  /** Where its first token starts. */
  readonly startMs: number;
  /** Where its last token starts (a word's tokens are told apart by their starts). */
  readonly lastMs: number;
  /** Where its last token ends. */
  readonly endMs: number;
}

/** What one decode answers. Never stored: the text goes to whoever asked. */
export interface VoiceTranscription {
  readonly text: string;
  readonly decodeMs: number;
  /** `decodeMs` divided by the audio's length: below 1 is faster than real time. */
  readonly realTimeFactor: number;
  /** The words with their times, when the engine reports them (sherpa's native engine does); absent means text only. */
  readonly words?: readonly HeardWord[];
}

/** Voice found in 16 kHz audio, as `[start, end)` sample offsets. */
export interface VoiceSpan {
  readonly start: number;
  readonly end: number;
}

/** What one interim decode covered: the audio it was the first to hear (`fromMs` to `toMs`), and the words it timed (the whole turn's, when it decoded the whole turn). */
export interface TurnDecode {
  readonly fromMs: number;
  readonly toMs: number;
  readonly words?: readonly HeardWord[] | undefined;
}

/**
 * One turn of speech, heard as it is spoken: the voice stream feeds it the audio as it arrives and asks for the words when the
 * pause comes. A turn holds the engine until it is finished or given up.
 */
export interface VoiceTurn {
  /**
   * What the text the last `push` answered was decoded from: the audio it covered, from where the decode before it ended (ms from the
   * start of the turn's audio), and its words with their times when the engine reports them. Absent from an engine that cannot say.
   */
  readonly decoded?: TurnDecode | undefined;
  /** The next audio of the turn (16 kHz mono, [-1, 1]). Answers the words heard so far when they changed, else `undefined`. */
  push(samples: Float32Array): Promise<string | undefined>;
  /** The turn is over: every word of it. */
  finish(): Promise<VoiceTranscription>;
  /** The turn is given up (too slow, or its stream ended). The engine is free for the next turn at once; a late answer is dropped. */
  cancel(): void;
}

/** The engine seen from the daemon: other plugins' code (the voice stream) and the routes. */
/**
 * What `language` is on each call: what this person speaks, as their device says it. TinyASR needs it; the other engines hear it by themselves.
 * `undefined`: a caller that does not know it (an older page), heard as English.
 */
export type SpokenLanguage = TinyLanguage | 'other' | undefined;

export interface VoiceEngineApi {
  view(language?: SpokenLanguage): Promise<VoiceEngineView>;
  /** Starts the download in the background and answers at once; poll {@link view}. Idempotent while installing. */
  install(language?: SpokenLanguage): Promise<VoiceEngineView>;
  /**
   * Stops the running install (the person's Cancel) and answers once it has ended: the file being written is dropped, what the
   * install saved is deleted, a working engine is kept. Nothing running: nothing changes.
   */
  cancelInstall(language?: SpokenLanguage): Promise<VoiceEngineView>;
  /** The person's Try again for the stop words' model: starts its download in the background and answers at once. */
  fetchStopWords(language?: SpokenLanguage): Promise<VoiceEngineView>;
  /** Unloads, then deletes the downloaded files. */
  remove(language?: SpokenLanguage): Promise<VoiceEngineView>;
  /** One whole take of 16 kHz mono samples in [-1, 1]. Loads the models first if they are not in memory. */
  transcribe(samples: Float32Array, language?: SpokenLanguage): Promise<VoiceTranscription>;
  /** Begins a turn that is heard as it is spoken. Loads the models first if they are not in memory. */
  openTurn(language?: SpokenLanguage): Promise<VoiceTurn>;
  /**
   * A call is opening: loads the models into memory before its first sound. Refused (`not_ready`) while an Install or a Remove runs:
   * nobody waits for this load, so it never gets in the way of one.
   */
  warm(language?: SpokenLanguage): Promise<void>;
  /** Where the voice is in 16 kHz mono samples (Silero VAD), for the pause that ends a turn. */
  detectSpeech(samples: Float32Array, language?: SpokenLanguage): Promise<readonly VoiceSpan[]>;
}

/** The engine's refusal: a stable code and a sentence a person reads. */
export class VoiceEngineError extends Error {
  constructor(
    /** `too_slow`: this machine makes the reply voice slower than it is heard (`daemon/lib/reply/pace.ts`), so it does not begin. */
    readonly code: VoiceEngineFailureCode | 'not_ready' | 'too_slow',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'VoiceEngineError';
  }
}

/**
 * The hosts Install reaches (the manifest's `permissions.network`): the file hosts, the CDN Hugging Face redirects to, PyPI's file host
 * (Google's library, inside the `mediapipe` wheel), and GitHub's release download with the host it redirects to (the small Google model
 * and the keyword spotter's model files, published releases of our litert-torch fork), and GitHub's file host (TinyASR's models, from the maker's
 * own repository at one commit). A step to any other host is refused; every file is checked against its size and SHA-256 before it is used.
 */
export const ENGINE_HOSTS = [
  'huggingface.co',
  '*.hf.co',
  'cdn.jsdelivr.net',
  'files.pythonhosted.org',
  'github.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
] as const;
