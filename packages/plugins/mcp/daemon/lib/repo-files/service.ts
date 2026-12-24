/**
 * A repository's harness files behind the one approval (docs/repo-trust.md): what they would run, whether the owner approved
 * exactly that, and the three acts around it — read it, refuse a start until it is approved (or pin the start to what was
 * approved), approve it and start the refused ferrets again.
 *
 * ONE approval covers the REPOSITORY: its key is the repository's identity (the normalized origin, or `local:<common dir>`; see
 * `../catalog/repo-identity.ts`), so every branch and every worktree or clone of it is covered by the same digest, and it asks
 * again only when the entries change. The digest is of exactly what the harness reads (`./surface.ts`), so nothing the harness
 * would read differently is approved by it.
 *
 * THE LAUNCH IS PINNED TO WHAT WAS READ. For Claude the one read that is judged is the one the harness is handed: the parsed
 * documents ride on the launch as a `project-settings` part and Claude reads no live project settings file (not at start, not
 * when one changes). Codex has no such door (it reads `.codex/rules` itself), so its rules are read and judged TWICE, the second
 * read being the last act before the launch goes on; what stays open is the window after it (docs/repo-trust.md).
 *
 * THE PERSON'S OWN HOME is the one folder whose `.claude` files are not a repository's: a Claude ferret working in the home folder of
 * the user the daemon runs as (by identity, with no git checkout in or above it) that has something to approve starts without the
 * approval, pinned to what it read reduced to `permissions.deny` and `permissions.ask`; Codex and Kiro read those files themselves
 * and are judged as ever (docs/repo-trust.md › Your own home folder).
 *
 * A start that is refused is never dropped silently: the refusal names every file, the owner gets an agenda ask about the ferret
 * that shows each command in full, and the ferret is remembered (`waiting`) so the approval starts it again by itself.
 *
 * WHAT IS KEPT is a digest and, per entry, its place and a fingerprint: never a command, a value or a rule's text. WHAT IS SHOWN
 * (the read, the refusal, the ask) passes the Vault's redactor first, every field of it.
 */
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import {
  type McpCatalogStateFile,
  REPO_FILES_CONTENT_BOUNDARY,
  RepoFilesReadSchema,
  type RepoFileEntry,
  type RepoFilesApproved,
  type RepoFilesChanges,
  type RepoFilesRead,
  type RepoFilesState,
  type RepoFilesWaiting,
} from '../../../contract/index.ts';
import { type RepoFacts, repoIdentity } from '../catalog/repo-identity.ts';
import { coversOf } from '../catalog/trust.ts';
import { McpDocumentUnreadable, McpInventoryRefusal } from '../inventory/service.ts';
import { denyAndAskOnly, ownHomeNote } from './own-home.ts';
import {
  baselineOf,
  CLAUDE_SETTINGS_SOURCES,
  claudeEntries,
  codexEntries,
  commandOf,
  entriesDigest,
  entryChanges,
  filesOf,
  KIRO_DOCUMENT_DIRECTORIES,
  KIRO_SETTINGS_FILES,
  kiroEntries,
  type RepoFilesFamily,
  scriptEntry,
  scriptReferences,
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
  /**
   * The parsed JSON of a Claude settings file relative to the ferret's folder, or — with `outside` — relative to ANOTHER folder
   * (the main checkout of a linked worktree); `null` when it is not there. Throws {@link McpDocumentUnreadable}.
   */
  json(ferret: string, folder: string, relative: string, outside?: string): Promise<unknown>;
  /** The text of a plain file of the ferret's folder (a script a command runs); `null` when it is not there. Throws {@link McpDocumentUnreadable}. */
  file(ferret: string, folder: string, relative: string): Promise<string | null>;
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
  /**
   * Whether a folder is, with certainty, the daemon's own home folder (`../../adapters/own-home.ts`: by identity, no link, no git
   * checkout in or above it). Absent, a throw and any doubt: no. A Claude ferret in such a folder is not asked, and starts pinned to
   * the deny and ask rules alone (docs/repo-trust.md › Your own home folder).
   */
  ownHome?(folder: string): Promise<boolean>;
  /** The GitHub organizations the owner trusts (the MCP allowlist): an approval of an organization counts only while it is listed. */
  orgs(): readonly string[];
  /** The gate's files family (`claude`, `codex`, `kiro`); unlisted harnesses pass through (docs/repo-trust.md). */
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

/** What a Claude launch is pinned to: the approved settings documents (lowest precedence first) and the folders whose memory files load. */
export interface RepoFilesPin {
  readonly documents: readonly Record<string, unknown>[];
  readonly directories: readonly string[];
}

/** A pin as {@link RepoFiles.gate} hands it on: with whether the repository is TRUSTED, so its own skills, agents and commands load. */
export interface RepoFilesGatePin extends RepoFilesPin {
  readonly content: boolean;
}

/** One reading of a ferret's repository files. */
export interface RepoFilesReading {
  /** What a person is shown (masked). */
  readonly read: RepoFilesRead;
  /** The approval key (`<family>\n<repository key>`); absent when there is nothing to approve. */
  readonly key?: string;
  /** The entries as the files hold them (text not masked): what the digest is of. */
  readonly raw: readonly RepoFileEntry[];
  /** Claude only: the very documents `raw` was made from, to pin the launch to. Never shown, never kept. */
  readonly pin?: RepoFilesPin;
}

const FILE_LIST_LIMIT = 6_000;
const NOTHING: RepoFilesState = 'none';
const MOST_APPROVALS = 16;

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The one line a ferret's panel and its refusal start from: what is off, in which files. */
function offLine(entries: readonly RepoFileEntry[], changed: boolean): string {
  const allFiles = filesOf(entries).join(', ');
  const files = allFiles.length > 600 ? allFiles.slice(0, 600) + '… (review lists every file)' : allFiles;
  const kinds = [
    entries.some(entry => entry.kind === 'hook') ? 'hooks' : undefined,
    entries.some(entry => entry.kind === 'env') ? 'environment variables' : undefined,
    entries.some(entry => entry.kind === 'command') ? 'commands' : undefined,
    entries.some(entry => entry.kind === 'script') ? 'scripts they run' : undefined,
    entries.some(entry => entry.kind === 'rule') ? 'rules that allow commands' : undefined,
  ].filter(kind => kind !== undefined);
  return `${changed ? 'Changed since you approved them: ' : ''}${plural(entries.length, 'item', 'items')} (${kinds.join(', ')}) in ${files} would run or change what this ferret starts with, so it did not start.`;
}

/** What approving does NOT do for Claude: trust the repository's own skills, agents and commands (docs/repo-trust.md). */
const TRUST_WORDS = ` ${REPO_FILES_CONTENT_BOUNDARY}`;

const sentence = (line: string, family: RepoFilesFamily | undefined): string =>
  `${line} Approve them once for this repository (the ferret's MCP panel, or its ask on the agenda) and it starts by itself.${family === 'claude' ? TRUST_WORDS : ''}`;

/** The main checkout of a repository (where Claude keeps the one `settings.local.json` every worktree shares), when git says. */
function mainCheckout(facts: RepoFacts): string | undefined {
  if (facts.top === undefined) return undefined;
  const common = facts.common.replace(/\/+$/u, '');
  return common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : undefined;
}

export class RepoFiles {
  constructor(private readonly deps: RepoFilesDeps) {}

  /** What this ferret's repository files stand at: read now, from the files, once. */
  async read(subject: RepoFilesSubject): Promise<RepoFilesReading> {
    const family = this.deps.family(subject.harness);
    const folder = subject.folder;
    if (family === undefined) return { read: { state: NOTHING, folder, entries: [] }, raw: [] };
    const facts = await this.deps.facts(folder.replace(/\/+$/u, ''));
    let found: { entries: readonly RepoFileEntry[]; pin?: RepoFilesPin };
    try {
      found = await this.#found(family, subject, facts);
    } catch (error) {
      if (!(error instanceof McpDocumentUnreadable)) throw error;
      return {
        read: {
          state: 'unreadable',
          folder,
          entries: [],
          line: `${await this.deps.redact(error.message)} The harness would read it and Ferretry cannot tell what it runs, so this ferret did not start: make it a plain file Ferretry can read, or remove it.`,
        },
        raw: [],
      };
    }
    const raw = sorted(found.entries);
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
    const pinned = found.pin === undefined ? {} : { pin: found.pin };
    if (raw.length === 0) return { read: { state: NOTHING, folder, entries: [] }, raw, ...pinned };
    const state = await this.deps.state.read();
    const key = `${family}\n${repoIdentity(facts).key}`;
    const digest = entriesDigest(raw);
    const approvals = state.files[key] ?? [];
    const shown = await this.#masked(raw);
    if (approvals.some(approval => approval.digest === digest))
      return { read: { state: 'approved', folder, entries: shown, digest }, key, raw, ...pinned };
    // The person's own home, Claude Code: something there WOULD be approved, but those files are their own user settings. It starts
    // without the approval, pinned to the SAME read reduced to `permissions.deny` and `permissions.ask` (docs/repo-trust.md ›
    // Your own home folder): nothing of it can run or allow, and nothing that took a permission away is lost. A deny or ask of another
    // shape is not dropped: it is asked about as for any repository. An approved or empty home never gets here (today's path).
    const reduced =
      family === 'claude' && found.pin !== undefined ? await this.#ownHomeReduced(folder, found.pin) : undefined;
    if (reduced !== undefined) return { read: { state: NOTHING, folder, entries: [] }, raw: [], pin: reduced };
    const latest = approvals.at(-1);
    // Codex and Kiro in the person's own home are asked as ever, and told why (their own settings; these programs read them by themselves).
    const note = await this.#homeNote(family, folder);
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
          line: offLine(shown, false) + note,
          ...(warning === undefined ? {} : { warning }),
        },
        key,
        raw,
        ...pinned,
      };
    const changes = entryChanges(latest.entries, raw);
    return {
      read: {
        state: 'changed',
        folder,
        entries: shown,
        digest,
        line: offLine(shown, true) + note,
        changes: await this.#maskedChanges(changes),
        ...(warning === undefined ? {} : { warning }),
      },
      key,
      raw,
      ...pinned,
    };
  }

  /** The pin of an own-home launch: the one read, reduced to deny and ask; `undefined` when it is not the own home or cannot be reduced. */
  async #ownHomeReduced(folder: string, pin: RepoFilesPin): Promise<RepoFilesPin | undefined> {
    const documents = denyAndAskOnly(pin.documents);
    return documents !== undefined && (await this.#isOwnHome(folder)) ? { ...pin, documents } : undefined;
  }

  /** The sentence that says why Codex or Kiro ask in the person's own home folder (leading space), or nothing. */
  async #homeNote(family: RepoFilesFamily, folder: string): Promise<string> {
    const note = ownHomeNote(family);
    return note !== undefined && (await this.#isOwnHome(folder)) ? ` ${note}` : '';
  }

  async #isOwnHome(folder: string): Promise<boolean> {
    try {
      return (await this.deps.ownHome?.(folder)) === true;
    } catch {
      return false;
    }
  }

  /**
   * Called by every launch. Nothing to approve, or an approved digest, passes — and answers what the launch is pinned to (Claude:
   * the documents it was judged on); anything else refuses the start with the sentence the owner reads, after the ferret is
   * remembered and the ask is raised. A Codex launch is judged a second time at the end, and refused if the rules moved in between.
   */
  async gate(subject: RepoFilesSubject): Promise<RepoFilesGatePin | undefined> {
    const first = await this.#judge(subject);
    if (this.deps.family(subject.harness) !== 'codex')
      return first.pin === undefined ? undefined : { ...first.pin, content: await this.#trusted(subject) };
    // The last act before the harness is started: what Codex will read is read again and must be the same bytes' digest.
    const second = await this.#judge(subject);
    if (second.read.digest !== first.read.digest || second.read.state !== first.read.state)
      throw new LaunchRefusal(
        'This ferret was not started: its repository rules changed while it was being started. Start it again.',
      );
    return undefined;
  }

  /**
   * Whether the owner trusts this repository RIGHT NOW, by the identity every approval here is kept under: an MCP approval (W1c: this
   * branch, every branch and worktree, or an allowlisted organization) covers it. Only then do its own skills, agents and commands
   * load: a command can run shell lines when it is used, a skill can allow tools without asking and an agent carries its own
   * tools, so a repository new to the owner loads none of them. An approval of its HARNESS FILES (hooks, env, rules) is a different
   * decision and never counts, a Codex-only one least of all; so revoking the last MCP approval loads none of it at the next launch.
   */
  async #trusted(subject: RepoFilesSubject): Promise<boolean> {
    const identity = repoIdentity(await this.deps.facts(subject.folder.replace(/\/+$/u, '')));
    const state = await this.deps.state.read();
    return coversOf(state.grants, identity, this.deps.orgs()).length > 0;
  }

  async #judge(subject: RepoFilesSubject): Promise<RepoFilesReading> {
    const reading = await this.read(subject);
    const { read, key } = reading;
    if (read.state === 'none' || read.state === 'approved') return reading;
    if (read.state === 'unreadable' || key === undefined || read.digest === undefined)
      throw new LaunchRefusal(read.line ?? 'This ferret was not started: its repository files cannot be read.');
    const ask = await this.#raise(subject, key, read);
    const digest = read.digest;
    await this.deps.state.update(file => ({
      file: {
        ...file,
        waiting: { ...file.waiting, [subject.id]: { key, digest, ...(ask === undefined ? {} : { ask }) } },
      },
      result: undefined,
    }));
    throw new LaunchRefusal(sentence(read.line ?? offLine([], false), this.deps.family(subject.harness)));
  }

  /**
   * Approves exactly the digest the person saw, and starts again every ferret that was refused for exactly these files. A digest
   * that is not what the files say now — including a folder that has nothing to approve any more — is refused, and starts nothing.
   */
  async approve(subject: RepoFilesSubject, digest: string): Promise<RepoFilesApproved> {
    const { read, key, raw } = await this.read(subject);
    if (read.state === 'unreadable')
      throw new McpInventoryRefusal(409, 'repo_files_unreadable', read.line ?? 'These files cannot be read.');
    if (key === undefined || read.digest !== digest)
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
              { digest, entries: [...baselineOf(raw)], at: this.deps.now() },
            ].slice(-MOST_APPROVALS),
          },
        },
        result: undefined,
      }));
    return { approval: 'approved', changed, resumed: await this.#start(key, digest) };
  }

  /**
   * Starts again every waiting ferret of THIS approval — the same key AND the same digest, claimed in one write so two approvals
   * never start one ferret twice. A ferret that did not start goes back to waiting (so a later approval or start finds it), and an
   * ask is closed only when every ferret waiting on it started.
   */
  async #start(key: string, digest: string): Promise<number> {
    const claimed = await this.deps.state.update(file => {
      const due = Object.entries(file.waiting).filter(([, row]) => row.key === key && row.digest === digest);
      if (due.length === 0) return { result: [] as [string, RepoFilesWaiting][] };
      const gone = new Set(due.map(([id]) => id));
      return {
        file: { ...file, waiting: Object.fromEntries(Object.entries(file.waiting).filter(([id]) => !gone.has(id))) },
        result: due,
      };
    });
    const started: [string, RepoFilesWaiting][] = [];
    const failed: [string, RepoFilesWaiting][] = [];
    for (const row of claimed)
      ((await this.deps.ferrets.resume(row[0]).catch(() => false)) ? started : failed).push(row);
    if (failed.length > 0)
      await this.deps.state.update(file => ({
        file: {
          ...file,
          waiting: {
            ...Object.fromEntries(failed),
            // A refusal that waited again while this ran has the newer row.
            ...file.waiting,
          },
        },
        result: undefined,
      }));
    const stillWaiting = new Set(failed.flatMap(([, row]) => (row.ask === undefined ? [] : [row.ask])));
    const closed = new Set<string>();
    for (const [, row] of started) {
      if (row.ask === undefined || stillWaiting.has(row.ask) || closed.has(row.ask)) continue;
      closed.add(row.ask);
      await this.deps.asks?.close(row.ask, 'Approved: the ferret starts again by itself.').catch(() => undefined);
    }
    return started.length;
  }

  /** The entries a ferret's files make, and what a Claude launch is pinned to. `file` and `label` are masked here, so no later step can show them raw. */
  async #found(
    family: RepoFilesFamily,
    subject: RepoFilesSubject,
    facts: RepoFacts,
  ): Promise<{ entries: readonly RepoFileEntry[]; pin?: RepoFilesPin }> {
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
      return {
        entries: await this.#scrubbed(
          [...settings, ...documents.flat()].flatMap(({ file, document }) => kiroEntries(file, document)),
        ),
      };
    }
    if (family === 'codex')
      return {
        entries: await this.#scrubbed(codexEntries(await this.deps.reader.rules(subject.id, subject.folder))),
      };
    const folder = subject.folder.replace(/\/+$/u, '');
    const main = mainCheckout(facts);
    const documents: { file: string; document: unknown }[] = [];
    for (const source of CLAUDE_SETTINGS_SOURCES) {
      if (source.folder === 'main' && (main === undefined || main === folder)) continue;
      documents.push({
        file: source.file,
        document: await this.deps.reader.json(
          subject.id,
          subject.folder,
          source.relative,
          source.folder === 'main' ? main : undefined,
        ),
      });
    }
    const settings = documents.flatMap(({ file, document }) => claudeEntries(file, document));
    const scripts = await this.#scripts(subject, settings);
    return {
      entries: await this.#scrubbed([...settings, ...scripts]),
      pin: {
        documents: documents.flatMap(({ document }) => (isRecord(document) ? [document] : [])),
        directories: [subject.folder],
      },
    };
  }

  /** The repository's own files the commands name by path, each as an entry with its content. */
  async #scripts(subject: RepoFilesSubject, entries: readonly RepoFileEntry[]): Promise<readonly RepoFileEntry[]> {
    const paths = [
      ...new Set(
        entries.flatMap(entry => {
          const command = commandOf(entry);
          return command === undefined ? [] : scriptReferences(command, subject.folder);
        }),
      ),
    ].sort();
    const found: RepoFileEntry[] = [];
    for (const path of paths) {
      try {
        const content = await this.deps.reader.file(subject.id, subject.folder, path);
        if (content !== null) found.push(scriptEntry(path, content));
      } catch (error) {
        if (!(error instanceof McpDocumentUnreadable)) throw error;
        found.push({
          file: path,
          kind: 'script',
          label: path,
          text: `A command runs this file and it is not a plain file Ferretry can read (${error.message}).`,
        });
      }
    }
    return found;
  }

  async #scrubbed(entries: readonly RepoFileEntry[]): Promise<readonly RepoFileEntry[]> {
    return await Promise.all(
      entries.map(async entry => ({
        ...entry,
        file: await this.deps.redact(entry.file),
        label: await this.deps.redact(entry.label),
      })),
    );
  }

  async #masked(entries: readonly RepoFileEntry[]): Promise<readonly RepoFileEntry[]> {
    return await Promise.all(entries.map(async entry => ({ ...entry, text: await this.deps.redact(entry.text) })));
  }

  async #maskedChanges(changes: RepoFilesChanges): Promise<RepoFilesChanges> {
    return {
      added: await this.#masked(changes.added),
      removed: changes.removed,
      changed: await this.#masked(changes.changed),
    };
  }

  /** One ask per repository and digest: every command in full (masked), and where to approve. */
  async #raise(subject: RepoFilesSubject, key: string, read: RepoFilesRead): Promise<string | undefined> {
    if (this.deps.asks === undefined) return undefined;
    const lines = read.entries.map(entry => `- ${entry.file} › ${entry.label}: ${entry.text}`);
    let context = lines.join('\n');
    if (context.length > FILE_LIST_LIMIT)
      context = `${context.slice(0, FILE_LIST_LIMIT)}\n… (the ferret's MCP panel shows all ${read.entries.length})`;
    const where = await this.deps.redact(subject.folder.split('/').filter(Boolean).at(-1) ?? 'this repository');
    return await this.deps.asks
      .raise({
        key: `${key}\n${read.digest}`,
        ferret: subject.id,
        title: `Approve the harness files of ${where}`,
        why: read.line ?? 'A repository file would run or allow commands.',
        context,
        howToResolve:
          "Open the ferret's MCP panel and approve exactly what is listed. The ferret starts by itself, and so does every other ferret waiting for the same files.",
      })
      .catch(() => undefined);
  }
}
