import { RepoFilesReadSchema } from '../../../contract/index.ts';
/**
 * A repository's harness files behind the one approval (docs/repo-trust.md): what they would run, whether the owner approved
 * exactly that, and the three acts around it — read it, refuse a start until it is approved, approve it and start the refused
 * ferrets again.
 *
 * ONE approval covers the REPOSITORY: its key is the repository's identity (the normalized origin, or `local:<common dir>`; see
 * `../catalog/repo-identity.ts`), so every branch and every worktree or clone of it is covered by the same digest, and it asks
 * again only when the entries change. The digest is of exactly what the harness reads (`./surface.ts`), so nothing the harness
 * would read differently is approved by it.
 *
 * A start that is refused is never dropped silently: the refusal names every file, the owner gets an agenda ask about the ferret
 * that shows each command in full, and the ferret is remembered (`waiting`) so the approval starts it again by itself.
 */
import { LaunchRefusal, UnsupportedHarnessFamilyError } from '@ferretry/core-ferrets/contract';
import type {
  McpCatalogStateFile,
  RepoFileEntry,
  RepoFilesApproved,
  RepoFilesRead,
  RepoFilesState,
} from '../../../contract/index.ts';
import { type RepoFacts, repoIdentity } from '../catalog/repo-identity.ts';
import { McpDocumentUnreadable, McpInventoryRefusal } from '../inventory/service.ts';
import {
  KIRO_SETTINGS_FILES,
  KIRO_DOCUMENT_DIRECTORIES,
  kiroEntries,
  CLAUDE_SETTINGS_FILES,
  claudeEntries,
  codexEntries,
  entriesDigest,
  entryChanges,
  filesOf,
  type RepoFilesFamily,
  sorted,
} from './surface.ts';

/** The files of one ferret's folder, read through its own root: a link, a device file and a path out of the folder are refused there. */
export interface RepoFilesReader {
  /** JSON and Markdown agent/hook documents of a workspace directory; absent folders are empty, unreadable files refuse. */
  documents(
    ferret: string,
    folder: string,
    directory: string,
    suffixes?: readonly string[],
  ): Promise<readonly { readonly file: string; readonly document: unknown }[]>;
  /** The parsed JSON of a file relative to the folder; `null` when it is not there. Throws {@link McpDocumentUnreadable}. */
  json(ferret: string, folder: string, relative: string): Promise<unknown>;
  /** The `*.rules` files of `.codex/rules`, each by name; none when the folder is not there. Throws {@link McpDocumentUnreadable}. */
  rules(ferret: string, folder: string): Promise<readonly { readonly name: string; readonly text: string }[]>;
}

/** The owner's agenda: one ask per repository and digest, closed when the digest is approved. */
export interface RepoFilesAsks {
  /** The id of the ask, or `undefined` when it could not be raised (the refusal still names everything). */
  raise(request: {
    readonly key: string;
    readonly ferret: string;
    readonly title: string;
    readonly why: string;
    readonly context: string;
    readonly howToResolve: string;
  }): Promise<string | undefined>;
  close(id: string, note: string): Promise<void>;
}

/** What of a ferret decides which files its harness reads. */
export interface RepoFilesSubject {
  readonly id: string;
  readonly harness: string;
  readonly folder: string;
}

export interface RepoFilesDeps {
  readonly reader: RepoFilesReader;
  /** `state/mcp/catalog.json`: read, and changed through the catalog's one write queue (its other writers never lose an update). */
  readonly state: {
    read(): Promise<McpCatalogStateFile>;
    update<T>(change: (file: McpCatalogStateFile) => { file?: McpCatalogStateFile; result: T }): Promise<T>;
  };
  /** What git says about a folder (`gitRepoFacts`). */
  facts(root: string): Promise<RepoFacts>;
  /** The files family of a harness (`claude`, `codex`), or `undefined` for a harness with none. */
  family(harness: string): RepoFilesFamily | undefined;
  readonly ferrets: {
    get(id: string): Promise<RepoFilesSubject | undefined>;
    /** Starts a ferret whose start was refused again: its resume, as the person who just approved. Resolves whether it started. */
    resume(id: string): Promise<boolean>;
  };
  /** Absent: the agenda is not reachable; the refusal sentence still names everything. */
  readonly asks?: RepoFilesAsks;
  /** Masks what the Vault holds: a command may carry a key the person stored. */
  readonly redact: (text: string) => Promise<string>;
  readonly now: () => string;
}

/** One reading of a ferret's repository files. */
export interface RepoFilesReading {
  readonly read: RepoFilesRead;
  /** The approval key (`<family>\n<repository key>`); absent when there is nothing to approve. */
  readonly key?: string;
  /** The entries as the files hold them (not masked): what the digest is of. */
  readonly raw: readonly RepoFileEntry[];
}

const FILE_LIST_LIMIT = 6_000;
const NOTHING: RepoFilesState = 'none';

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The one line a ferret's panel and its refusal start from: what is off, in which files. */
function offLine(entries: readonly RepoFileEntry[], changed: boolean): string {
  const allFiles = filesOf(entries).join(', ');
  const files = allFiles.length > 600 ? allFiles.slice(0, 600) + '… (review lists every file)' : allFiles;
  const kinds = [
    entries.some(entry => entry.kind === 'hook') ? 'hooks' : undefined,
    entries.some(entry => entry.kind === 'env') ? 'environment variables' : undefined,
    entries.some(entry => entry.kind === 'command') ? 'commands' : undefined,
    entries.some(entry => entry.kind === 'rule') ? 'rules that allow commands' : undefined,
  ].filter(kind => kind !== undefined);
  return `${changed ? 'Changed since you approved them: ' : ''}${plural(entries.length, 'item', 'items')} (${kinds.join(', ')}) in ${files} would run or change what this ferret starts with, so it did not start.`;
}

const sentence = (line: string): string =>
  `${line} Approve them once for this repository (the ferret's MCP panel, or its ask on the agenda) and it starts by itself.`;

export class RepoFiles {
  constructor(private readonly deps: RepoFilesDeps) {}

  /** What this ferret's repository files stand at: read now, from the files. */
  async read(subject: RepoFilesSubject): Promise<RepoFilesReading> {
    const family = this.deps.family(subject.harness);
    const folder = subject.folder;
    if (family === undefined)
      return {
        read: {
          state: 'unreadable',
          folder,
          entries: [],
          line: new UnsupportedHarnessFamilyError(subject.harness).message,
        },
        raw: [],
      };
    let raw: readonly RepoFileEntry[];
    try {
      raw = sorted(await this.#entries(family, subject));
    } catch (error) {
      if (!(error instanceof McpDocumentUnreadable)) throw error;
      return {
        read: {
          state: 'unreadable',
          folder,
          entries: [],
          line: `${error.message} The harness would read it and Ferretry cannot tell what it runs, so this ferret did not start: make it a plain file Ferretry can read, or remove it.`,
        },
        raw: [],
      };
    }
    if (!RepoFilesReadSchema.safeParse({ state: 'pending', folder, entries: raw }).success)
      return {
        read: {
          state: 'unreadable',
          folder,
          entries: [],
          line: 'Repository execution files exceed the review limits (2048 items, 65536 characters per item); split or shorten them, then try again.',
        },
        raw: [],
      };
    if (raw.length === 0) return { read: { state: NOTHING, folder, entries: [] }, raw };
    const [identity, state] = await Promise.all([
      this.deps.facts(folder.replace(/\/+$/u, '')).then(repoIdentity),
      this.deps.state.read(),
    ]);
    const key = `${family}\n${identity.key}`;
    const digest = entriesDigest(raw);
    const approvals = state.files[key] ?? [];
    const shown = await this.#masked(raw);
    if (approvals.some(approval => approval.digest === digest))
      return { read: { state: 'approved', folder, entries: shown, digest }, key, raw };
    const latest = approvals.at(-1);
    const masked = shown.some((entry, at) => entry.text !== raw[at]?.text);
    const warning = masked
      ? 'Part of what runs matches a stored secret and is masked; check the repository file before approving.'
      : undefined;
    if (latest === undefined)
      return {
        read: {
          state: 'pending',
          folder,
          entries: shown,
          digest,
          line: offLine(raw, false),
          ...(warning === undefined ? {} : { warning }),
        },
        key,
        raw,
      };
    const changes = entryChanges(latest.entries, raw);
    return {
      read: {
        state: 'changed',
        folder,
        entries: shown,
        digest,
        line: offLine(raw, true),
        changes: {
          added: await this.#masked(changes.added),
          removed: await this.#masked(changes.removed),
          changed: await Promise.all(
            changes.changed.map(async pair => ({
              before: (await this.#masked([pair.before]))[0] as RepoFileEntry,
              after: (await this.#masked([pair.after]))[0] as RepoFileEntry,
            })),
          ),
        },
        ...(warning === undefined ? {} : { warning }),
      },
      key,
      raw,
    };
  }

  /**
   * Called by every launch: nothing to approve, or an approved digest, passes; anything else refuses the start with the sentence the
   * owner reads, after the ferret is remembered and the ask is raised.
   */
  async gate(subject: RepoFilesSubject): Promise<void> {
    const { read, key } = await this.read(subject);
    if (read.state === 'none' || read.state === 'approved') return;
    if (read.state === 'unreadable' || key === undefined || read.digest === undefined)
      throw new LaunchRefusal(read.line ?? 'This ferret was not started: its repository files cannot be read.');
    const ask = await this.#raise(subject, key, read);
    await this.deps.state.update(file => ({
      file: {
        ...file,
        waiting: {
          ...file.waiting,
          [subject.id]: { key, digest: read.digest as string, ...(ask === undefined ? {} : { ask }) },
        },
      },
      result: undefined,
    }));
    throw new LaunchRefusal(sentence(read.line ?? offLine([], false)));
  }

  /** Approves exactly the digest the person saw, and starts again every ferret that was refused for these files. */
  async approve(subject: RepoFilesSubject, digest: string): Promise<RepoFilesApproved> {
    const { read, key, raw } = await this.read(subject);
    if (read.state === 'unreadable')
      throw new McpInventoryRefusal(409, 'repo_files_unreadable', read.line ?? 'These files cannot be read.');
    if (read.state === 'none' || key === undefined)
      return { approval: 'approved', changed: false, resumed: await this.#start(undefined) };
    if (read.digest !== digest)
      throw new McpInventoryRefusal(
        409,
        'repo_files_changed',
        'These files changed since you looked at them. Read them again, then approve what they say now.',
      );
    const changed = read.state !== 'approved';
    if (changed)
      await this.deps.state.update(file => ({
        file: {
          ...file,
          files: {
            ...file.files,
            [key]: [
              ...(file.files[key] ?? []).filter(old => old.digest !== digest),
              { digest, entries: [...raw], at: this.deps.now() },
            ].slice(-16),
          },
        },
        result: undefined,
      }));
    return { approval: 'approved', changed, resumed: await this.#start(key) };
  }

  /** Starts again every waiting ferret of this approval (every waiting one when `key` is absent), closing the asks that told the owner. */
  async #start(key: string | undefined): Promise<number> {
    const state = await this.deps.state.read();
    const due = Object.entries(state.waiting).filter(([, waiting]) => key === undefined || waiting.key === key);
    if (due.length === 0) return 0;
    await this.deps.state.update(file => ({
      file: {
        ...file,
        waiting: Object.fromEntries(Object.entries(file.waiting).filter(([id]) => !due.some(([gone]) => gone === id))),
      },
      result: undefined,
    }));
    const closed = new Set<string>();
    let started = 0;
    for (const [id, waiting] of due) {
      if (waiting.ask !== undefined && !closed.has(waiting.ask)) {
        closed.add(waiting.ask);
        await this.deps.asks?.close(waiting.ask, 'Approved: the ferret starts again by itself.').catch(() => undefined);
      }
      if (await this.deps.ferrets.resume(id).catch(() => false)) started += 1;
    }
    return started;
  }

  async #entries(family: RepoFilesFamily, subject: RepoFilesSubject): Promise<readonly RepoFileEntry[]> {
    if (family === 'kiro') {
      const settings = await Promise.all(
        KIRO_SETTINGS_FILES.map(async file => ({
          file,
          document: await this.deps.reader.json(subject.id, subject.folder, file),
        })),
      );
      const documents = await Promise.all(
        KIRO_DOCUMENT_DIRECTORIES.map(
          async ({ directory, suffixes }) =>
            await this.deps.reader.documents(subject.id, subject.folder, directory, suffixes),
        ),
      );
      return [...settings, ...documents.flat()].flatMap(({ file, document }) => kiroEntries(file, document));
    }
    if (family === 'codex') return codexEntries(await this.deps.reader.rules(subject.id, subject.folder));
    const documents = await Promise.all(
      CLAUDE_SETTINGS_FILES.map(async file => ({
        file,
        document: await this.deps.reader.json(subject.id, subject.folder, file),
      })),
    );
    return documents.flatMap(({ file, document }) => claudeEntries(file, document));
  }

  async #masked(entries: readonly RepoFileEntry[]): Promise<readonly RepoFileEntry[]> {
    return await Promise.all(entries.map(async entry => ({ ...entry, text: await this.deps.redact(entry.text) })));
  }

  /** One ask per repository and digest: every command in full (masked), and where to approve. */
  async #raise(subject: RepoFilesSubject, key: string, read: RepoFilesRead): Promise<string | undefined> {
    if (this.deps.asks === undefined) return undefined;
    const lines = read.entries.map(entry => `- ${entry.file} › ${entry.label}: ${entry.text}`);
    let context = lines.join('\n');
    if (context.length > FILE_LIST_LIMIT)
      context = `${context.slice(0, FILE_LIST_LIMIT)}\n… (the ferret's MCP panel shows all ${read.entries.length})`;
    return await this.deps.asks
      .raise({
        key: `${key}\n${read.digest}`,
        ferret: subject.id,
        title: `Approve the harness files of ${subject.folder.split('/').filter(Boolean).at(-1) ?? 'this repository'}`,
        why: read.line ?? 'A repository file would run or allow commands.',
        context,
        howToResolve:
          "Open the ferret's MCP panel and approve exactly what is listed. The ferret starts by itself, and so does every other ferret waiting for the same files.",
      })
      .catch(() => undefined);
  }
}
