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
  read(id: string, hash: string): Promise<FileSet | undefined>;
  /** The absolute path of a copy's folder. */
  dir(id: string, hash: string): FencedPath;
  /** Keeps the client bundle built from a copy, beside it and named by the copy's hash: the bytes that are served, byte for byte. */
  writeBundle(id: string, hash: string, bytes: Uint8Array): Promise<void>;
  /** The kept bundle of a copy, or `undefined` when there is none. */
  readBundle(id: string, hash: string): Promise<Uint8Array | undefined>;
  /** Removes every copy (and its bundle) of a plugin except those named in `keep`, or all of them. */
  prune(id: string, keep?: readonly string[]): Promise<void>;
}

export interface ApprovalRecord {
  all(): Promise<Readonly<Record<string, ApprovedPlugin>>>;
  /** Records the owner's yes. The version recorded as running is left as it was: a yes does not prove anything. */
  set(id: string, approved: Omit<ApprovedPlugin, 'running'>): Promise<void>;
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

/** Builds a plugin's client half into one browser JS file from an APPROVED copy's folder, by a sealed Bun run outside the daemon. */
export interface ClientBundler {
  build(directory: FencedPath): Promise<Bundled>;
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
