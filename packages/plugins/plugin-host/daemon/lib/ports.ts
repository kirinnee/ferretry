import type { AskRef, RaiseInput, RaiseMeta, RequestMeta, CloseInput } from '@ferretry/core-asks/contract/v2';
import type { FencedPath } from '@ferretry/kernel/contract';
import type { ApprovedPlugin, RunningPlugin } from '../../contract/index.ts';
import type { FileSet } from './files.ts';

/** What the service needs from the world, as seams: every one has a real adapter and a test fake. */

/** A folder read: its files, or why it cannot be reviewed as one. */
export type FolderRead =
  | { readonly ok: true; readonly files: FileSet }
  | { readonly ok: false; readonly reason: string };

/** `$FY_HOME/plugins/<id>/`: the folders an owner or a ferret edits. Nothing read here is ever run. */
export interface SourceFolders {
  /** The folder names, valid or not. */
  ids(): Promise<readonly string[]>;
  /** A cheap change mark of one folder (names, sizes, times), so an unchanged folder is not read again. `undefined` when it is gone. */
  mark(id: string): Promise<string | undefined>;
  /** The whole folder, read once: the bytes that are hashed are the bytes that are used. `undefined` when it is gone. */
  read(id: string): Promise<FolderRead | undefined>;
  /** Makes a new folder with these files; refuses a folder that exists. */
  create(id: string, files: FileSet): Promise<boolean>;
  /** Writes one generated file (`plugin.yaml`). */
  writeGenerated(id: string, name: string, text: string): Promise<void>;
  remove(id: string): Promise<void>;
}

/** The approved, content-addressed copies: what actually runs. Written only by an owner's approval. */
export interface ApprovedCopies {
  /** Writes the files under `<id>/<hash>/` and answers the folder's absolute path. */
  write(id: string, hash: string, files: FileSet): Promise<FencedPath>;
  /** Reads a copy back, to prove at boot that it still hashes to its name. */
  read(id: string, hash: string, options?: { readonly strict: true }): Promise<FileSet | undefined>;
  /** The absolute path of a copy's folder. */
  dir(id: string, hash: string): FencedPath;
  /** Keeps the BUILT file of one half of a copy, beside it and named by the copy's hash: the bytes that run or are served, byte for byte. */
  writeBuilt(id: string, hash: string, half: Half, bytes: Uint8Array): Promise<void>;
  /** The kept built file of a half, or `undefined` when there is none. */
  readBuilt(id: string, hash: string, half: Half): Promise<Uint8Array | undefined>;
  /** The absolute path of a half's built file: for the daemon half, the one file a process is started on. */
  builtPath(id: string, hash: string, half: Half): FencedPath;
  /** Removes every copy (and its built files) of a plugin except those named in `keep`, or all of them. */
  prune(id: string, keep?: readonly string[]): Promise<void>;
}

export interface ApprovalRecord {
  all(): Promise<Readonly<Record<string, ApprovedPlugin>>>;
  /** Records the owner's yes. The version recorded as running is left as it was: a yes does not prove anything. */
  set(id: string, approved: Omit<ApprovedPlugin, 'running'>): Promise<void>;
  /** Records the hashes of the built files of the approved version `hash` (a no-op when the record names another version). */
  markBuilt(id: string, hash: string, built: BuiltHashes): Promise<void>;
  /** Records the version that has proven itself, next to the approval. */
  markRunning(id: string, running: RunningPlugin): Promise<void>;
  /** Forgets the approval AND every rejected hash of this plugin. */
  delete(id: string): Promise<void>;
  /** The hashes the owner said no to, per plugin: a restart does not ask about them again. */
  rejected(): Promise<Readonly<Record<string, readonly string[]>>>;
  reject(id: string, hash: string): Promise<void>;
  forgetRejected(id: string): Promise<void>;
}

export type Bundled =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly error: string };

/** A plugin's two halves: the daemon half runs in its own process, the client half is served to the app. */
export type Half = 'daemon' | 'client';

/** The SHA-256 of each half's built file, as the approval record keeps them. */
export interface BuiltHashes {
  readonly clientHash?: string;
  readonly daemonHash?: string;
}

/**
 * Builds one half of an APPROVED copy into ONE JavaScript file, by a sealed Bun run outside the daemon. The file it answers is
 * THE security boundary of the plugin host: it is what is hashed, recorded, run and served. A build whose own list of inputs
 * names a file outside the copy, or code from a file that is not a code file, is refused (`lib/build-check.ts`).
 */
export interface HalfBundler {
  build(directory: FencedPath, half: Half, options?: BuildOptions): Promise<Bundled>;
}

/** What a build is told besides the copy: the owner reads the manifest's declaration at the yes, so the build holds it to that. */
export interface BuildOptions {
  /** The manifest declared `loadsCodeAtRunTime: true`: the built daemon file may load or run code at run time (the owner was told in red). */
  readonly loadsCodeAtRunTime?: boolean;
  /** The manifest named `programs`: the built daemon file may start programs (the owner was told in red). */
  readonly startsPrograms?: boolean;
}

/** The machine agenda, as this plugin uses it: one standing ask per plugin. */
export interface OwnerAsks {
  raise(input: RaiseInput, meta: RaiseMeta): Promise<AskRef>;
  close(ref: AskRef, input: CloseInput, meta: RequestMeta): Promise<void>;
}

/** SHA-256 and the identity signature, as the list needs them. */
export interface ListSigner {
  /** Signs the canonical bytes under the `plugin-list` kind; answers the key and the signature. */
  sign(canonical: Uint8Array): Promise<{ readonly publicKey: string; readonly signature: string }>;
}
