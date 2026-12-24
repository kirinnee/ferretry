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
 * A start that is refused is never dropped silently: the refusal names every file, the owner gets an agenda ask about the ferret
 * that shows each command in full, and the ferret is remembered (`waiting`) so the approval starts it again by itself.
 *
 * WHAT IS KEPT is a digest and, per entry, its place and a fingerprint: never a command, a value or a rule's text. WHAT IS SHOWN
 * (the read, the refusal, the ask) passes the Vault's redactor first, every field of it.
 */
import { clipAtWord, clipLines, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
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
  repoFilesContextOf,
} from '../../../contract/index.ts';
import { type RepoFacts, repoIdentity } from '../catalog/repo-identity.ts';
import { coversOf } from '../catalog/trust.ts';
import { McpDocumentUnreadable, McpInventoryRefusal } from '../inventory/service.ts';
import { leftOutSentences, settled, type PinLeftOut } from './pin-settle.ts';
import { anchorRulePaths, RulePathRefusal, sentenceAbout } from './rule-paths.ts';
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
  /** `approved` when the owner's yes settled it; otherwise the ask is withdrawn. */
  close(id: string, note: string, reason?: 'approved'): Promise<void>;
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
  /** The GitHub organizations the owner trusts (the MCP allowlist): an approval of an organization counts only while it is listed. */
  orgs(): readonly string[];
  /** The gate's files family (`claude`, `codex`, `kiro`); unlisted harnesses pass through (docs/repo-trust.md). */
  family(harness: string): RepoFilesFamily | undefined;
  readonly ferrets: {
    get(id: string): Promise<RepoFilesSubject | undefined>;
    /** Starts a ferret whose start was refused again: its resume, as the person who just approved. Resolves whether it started. */
    resume(id: string): Promise<boolean>;
    /** Where the ferret stands now: `undefined` when it is gone; `stopped` and `stoppedOnPurpose` (its end cause is "stopped", never a refused or failed start) otherwise. */
    status(id: string): Promise<{ readonly stopped: boolean; readonly stoppedOnPurpose: boolean } | undefined>;
  };
  /** Absent: the agenda is not reachable; the refusal sentence still names everything. */
  readonly asks?: RepoFilesAsks;
  /** Masks what the Vault holds: a command may carry a key the person stored. */
  readonly redact: (text: string) => Promise<string>;
  readonly now: () => string;
  /** One line for the daemon's log (a start's pin left something out). */
  readonly log?: (line: string) => void;
}

/** What a Claude launch is pinned to: the approved settings documents (lowest precedence first) and the folders whose memory files load. */
export interface RepoFilesPin {
  readonly documents: readonly Record<string, unknown>[];
  readonly directories: readonly string[];
  /** Set only when exception rules or invalid values were left out of the documents (pin-settle.ts): files, fields and numbers, never a rule or a value. */
  readonly leftOut?: PinLeftOut;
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
  const files = allFiles.length > 600 ? `${allFiles.slice(0, 600)}… (review lists every file)` : allFiles;
  const kinds = [
    entries.some(entry => entry.kind === 'hook') ? 'hooks' : undefined,
    entries.some(entry => entry.kind === 'env') ? 'environment variables' : undefined,
    entries.some(entry => entry.kind === 'command') ? 'commands' : undefined,
    entries.some(entry => entry.kind === 'script') ? 'scripts they run' : undefined,
    entries.some(entry => entry.kind === 'rule') ? 'rules that allow commands' : undefined,
  ].filter(kind => kind !== undefined);
  return `${changed ? 'Changed since you approved them: ' : ''}${plural(entries.length, 'item', 'items')} (${kinds.join(', ')}) in ${files} would run or change what this ferret starts with, so it did not start.`;
}

/**
 * What the ask says. The title is the topic in one line, never a command, with the folder's name cut at a word. The first line of
 * `why` says what happens now; under it, one point per line, which files, and the whole folder when the title had to cut it.
 */
export function repoFilesAskWords(
  read: Pick<RepoFilesRead, 'state' | 'entries'>,
  where: string,
): { readonly title: string; readonly why: string } {
  const { entries } = read;
  const noun = entries.some(entry => entry.kind === 'env')
    ? plural(entries.length, 'item', 'items')
    : plural(entries.length, 'command', 'commands');
  const head = `Approve ${noun} in `;
  const folder = clipAtWord(where, NOTICE_TITLE_LENGTH - head.length);
  const files = filesOf(entries);
  const shown = files.slice(0, 3).map(file => `\`${file}\``);
  const named = shown.join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');
  return {
    title: `${head}${folder}`,
    why: [
      `${read.state === 'changed' ? 'These changed since you approved them. ' : ''}The ferret waits, and starts by itself once you approve.`,
      '',
      `- ${named} would run commands or change what this ferret starts with.`,
      ...(folder === where ? [] : [`- Folder: ${where}`]),
    ].join('\n'),
  };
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
          line:
            error instanceof RulePathRefusal
              ? // The rule is masked first and cut after, so a stored secret cannot show its first part.
                `${sentenceAbout(error.kind, await this.deps.redact(error.rule))} This ferret did not start.`
              : `${await this.deps.redact(error.message)} The harness would read it and Ferretry cannot tell what it runs, so this ferret did not start: make it a plain file Ferretry can read, or remove it.`,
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
          line: offLine(shown, false),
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
        line: offLine(shown, true),
        changes: await this.#maskedChanges(changes),
        ...(warning === undefined ? {} : { warning }),
      },
      key,
      raw,
      ...pinned,
    };
  }

  /**
   * Called by every launch. Nothing to approve, or an approved digest, passes — and answers what the launch is pinned to (Claude:
   * the documents it was judged on); anything else refuses the start with the sentence the owner reads, after the ferret is
   * remembered and the ask is raised. A Codex launch is judged a second time at the end, and refused if the rules moved in between.
   */
  async gate(subject: RepoFilesSubject): Promise<RepoFilesGatePin | undefined> {
    const first = await this.#judge(subject);
    if (this.deps.family(subject.harness) !== 'codex') {
      if (first.pin === undefined) return undefined;
      if (first.pin.leftOut !== undefined)
        this.deps.log?.(
          `Pinned repository settings of ferret ${subject.id}: ${leftOutSentences(first.pin.leftOut).join(' ')}`,
        );
      return { ...first.pin, content: await this.#trusted(subject) };
    }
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
    // A row this ferret already had, for other files, is replaced: its ask closes unless another ferret still waits on it.
    const replaced = await this.deps.state.update(file => ({
      file: {
        ...file,
        waiting: { ...file.waiting, [subject.id]: { key, digest, ...(ask === undefined ? {} : { ask }) } },
      },
      result: file.waiting[subject.id],
    }));
    if (replaced?.ask !== undefined && replaced.ask !== ask)
      await this.#closeIfUnwanted(replaced.ask, 'The files changed, so a newer request replaces this one.');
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
      await this.deps.asks
        ?.close(row.ask, 'Approved: the ferret starts again by itself.', 'approved')
        .catch(() => undefined);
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
    // The entries above are of the files as they are; the PIN carries their path rules anchored to the working folder (rule-paths.ts),
    // and made safe to join into one file (pin-settle.ts).
    const pinned = settled(
      documents.flatMap(({ file, document }) =>
        isRecord(document) ? [{ file, document: anchorRulePaths(document, subject.folder) }] : [],
      ),
    );
    return {
      entries: await this.#scrubbed([...settings, ...scripts]),
      pin: {
        documents: pinned.documents,
        directories: [subject.folder],
        ...(pinned.leftOut === undefined ? {} : { leftOut: pinned.leftOut }),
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

  /** Closes an ask when no waiting row names it any more. */
  async #closeIfUnwanted(ask: string, note: string): Promise<void> {
    const file = await this.deps.state.read();
    if (Object.values(file.waiting).some(row => row.ask === ask)) return;
    await this.deps.asks?.close(ask, note).catch(() => undefined);
  }

  /** Drops a ferret's waiting row and closes its ask when nobody else waits on it. */
  async #withdraw(ferret: string, note: string): Promise<void> {
    const row = await this.deps.state.update(file => {
      const held = file.waiting[ferret];
      if (held === undefined) return { result: undefined };
      return {
        file: { ...file, waiting: Object.fromEntries(Object.entries(file.waiting).filter(([id]) => id !== ferret)) },
        result: held,
      };
    });
    if (row?.ask !== undefined) await this.#closeIfUnwanted(row.ask, note);
  }

  /**
   * A ferret that waits for an approval changed (`ferret.changed`). The ask must not outlive its reason, so the row and the ask go
   * when nothing waits for them any more: the ferret is gone or archived; a person stopped it (its end cause is "stopped" — a
   * REFUSED start ends `start_failed`, which is exactly when the ask is needed, so a failed or stopped-by-the-refusal ferret
   * keeps it); or it runs now with its files approved (or nothing left to approve). It reads the truth now, never the event's
   * words, so a late event of an older state closes nothing.
   */
  async changed(ferret: string, change: string, replacing: boolean): Promise<void> {
    if ((await this.deps.state.read()).waiting[ferret] === undefined || replacing) return;
    if (change === 'removed' || change === 'archived')
      return await this.#withdraw(ferret, 'The ferret is gone, so there is nothing left to approve.');
    const status = await this.deps.ferrets.status(ferret);
    if (status === undefined)
      return await this.#withdraw(ferret, 'The ferret is gone, so there is nothing left to approve.');
    if (status.stopped) {
      if (status.stoppedOnPurpose)
        await this.#withdraw(ferret, 'The ferret was stopped, so nothing waits for this approval.');
      return;
    }
    const subject = await this.deps.ferrets.get(ferret);
    if (subject === undefined) return;
    const { read } = await this.read(subject);
    if (read.state === 'approved' || read.state === 'none')
      await this.#withdraw(ferret, 'The ferret started without this approval, so nothing waits for it.');
  }

  /** One ask per repository and digest: every command in full (masked), and where to approve. */
  async #raise(subject: RepoFilesSubject, key: string, read: RepoFilesRead): Promise<string | undefined> {
    if (this.deps.asks === undefined) return undefined;
    let context = repoFilesContextOf(read.entries);
    if (context.length > FILE_LIST_LIMIT)
      context = `${clipLines(context, FILE_LIST_LIMIT)} (the review shows all ${read.entries.length})`;
    const where = await this.deps.redact(subject.folder.split('/').filter(Boolean).at(-1) ?? 'this repository');
    return await this.deps.asks
      .raise({
        key: `${key}\n${read.digest}`,
        ferret: subject.id,
        ...repoFilesAskWords(read, where),
        context,
        howToResolve:
          'Read what is listed, then approve it here. The ferret starts by itself, and so does every other ferret waiting for the same files.',
      })
      .catch(() => undefined);
  }
}
