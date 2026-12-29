import type { EngineFile } from './catalog.ts';
import type { ReplyCall, ReplyReply } from '../reply/protocol.ts';
import type { KeywordCall, KeywordReply, SpeechCall, SpeechReply } from './protocol.ts';

/**
 * The downloaded files; a present file is one whose hash was checked before it was written. No file is ever read whole into
 * the daemon: hashing and writing happen in the voice host's bulk lane, 64 KiB at a time.
 */
export interface EngineFilesPort {
  size(file: Pick<EngineFile, 'role'>): Promise<number | undefined>;
  /**
   * The files of `wanted` that are NOT the pinned ones, read back from disk now (a missing file is bad). The folder is one other
   * programs of this user can write and what is hashed here is what is loaded next, so this is asked before EVERY load. A file
   * this machine already proved, whose identity (device, inode, size, change times) has not moved, is not hashed again.
   */
  verify(wanted: readonly EngineFile[]): Promise<EngineFile[]>;
  /** Asked before each file is fetched, for the voice host saves it and takes memory of its own: rejects with `no_memory` while there is none for it. */
  mayFetch?(): Promise<void>;
  /**
   * Saves a download as it arrives. The file is moved onto its name only when it is exactly the pin (size and SHA-256); otherwise
   * nothing is kept and this rejects with `hash_mismatch` (or `write_failed` when it could not be saved).
   */
  put(file: EngineFile, chunks: AsyncIterable<Uint8Array>): Promise<void>;
  /** Saves bytes already in memory (the one library taken out of Google's wheel). */
  write(file: Pick<EngineFile, 'role'>, bytes: Uint8Array): Promise<void>;
  remove(file: Pick<EngineFile, 'role'>): Promise<void>;
  /**
   * Bytes free where the files are kept (the nearest folder that exists, so a first install is asked too).
   * `undefined` when the machine cannot say: no check is made.
   */
  freeBytes(): Promise<number | undefined>;
}

/** Files a runtime reads by path (the reply voice's model), not as bytes sent to it. */
export interface EnginePathsPort extends EngineFilesPort {
  /** Where the file is on this machine's disk, whether or not it is there yet. */
  pathOf(file: Pick<EngineFile, 'role'>): string;
}

/** `kernel.fetch.request`: the manifest's hosts only, and no redirect is followed for you. */
export interface HttpPort {
  request(url: string, init?: RequestInit): Promise<Response>;
}

/**
 * Why an engine let its thread go, for the one line the log says about it (`voice.host.let_go`): nobody used it for its idle time, an Install
 * needed its place, an Install's own proof was over (it is no use, and nothing follows it), another engine was picked, the person removed it, a call in it would not come back, or the daemon stops.
 */
export type LetGo = 'idle' | 'install' | 'tested' | 'pick' | 'removed' | 'stuck' | 'stopping';

/** One running worker thread, as an engine drives it: a request in, its reply out, matched by the thread. */
export interface RequestThread<Call, Reply> {
  /** Sends one request and answers its reply; rejects when the thread ends first. */
  call(request: Call, transfer?: readonly ArrayBuffer[]): Promise<Reply>;
  /** Ends the thread; `why` is only for the log. */
  terminate(why?: LetGo): Promise<void>;
  /** Called once when the thread ends. A host that ended on its own says why in a plain sentence; one that was ended on purpose says nothing. */
  onEnd(listener: (stopped?: string) => void): void;
}

/** One running speech thread, as the engine drives it. */
export type SpeechThread = RequestThread<SpeechCall, SpeechReply & { readonly ok: true }>;

/** One running keyword-spotter thread (the speech worker program, loaded with the spotter), as its engine drives it. */
export type KeywordThread = RequestThread<KeywordCall, KeywordReply & { readonly ok: true }>;

/** One running reply-voice thread, as its engine drives it. */
export type ReplyThread = RequestThread<ReplyCall, ReplyReply & { readonly ok: true }>;

/**
 * A model another feature fetches beside the native speech engine (the speaker model): it is counted in the Install's size, its
 * licence notice goes out with the engine's view, and Remove deletes it. The engine knows nothing else about it.
 */
export interface EngineCompanion {
  readonly model: EngineFile;
  /** The credit and licence of the model, shown wherever it is named. */
  readonly notice: string;
  /** Bytes of the model on disk now when it is whole, else 0. */
  bytesOnDisk(): Promise<number>;
  /** Ends whatever uses the model and deletes it (and any download of it in flight). Never rejects for a file that is not there. */
  remove(): Promise<void>;
}
