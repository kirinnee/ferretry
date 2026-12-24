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
  /**
   * Whether the ask still waits for the person: `open`; `later` when they put it off (it comes back); `closed` when they skipped it,
   * said it is not needed or it is gone; `undefined` when that cannot be read. Absent: the agenda is not reachable.
   */
  open?(id: string): Promise<'open' | 'later' | 'closed' | undefined>;
}

/**
 * What a resume answered, as the closed word the loop works with. ONLY the code `refused` can have come before a pane: Ferrets
 * answers it from the start's own checks (an unknown or not-yet-published runtime, "its models are not ready yet", "its auto launch
 * could not be checked", a taker's no), every one of them before anything is written. Every other code (a launch that failed, a
 * missing harness or folder …) is `failed`, never tried again by itself. The refusal's text is never read.
 */
export function resumeAnswerOf(
  result: { readonly ok: true } | { readonly ok: false; readonly error: { readonly code: string } },
): 'started' | 'refused' | 'failed' {
  if (result.ok) return 'started';
  return result.error.code === 'refused' ? 'refused' : 'failed';
}

/** What the retry loop needs from the daemon: a sleep that ends with it, whether it is stopping, and one log line per outcome. */
export interface RepoFilesRetry {
  sleep(ms: number): Promise<void>;
  /** The wall clock, in ms: how long ago the loop was armed, whatever the sleeps did (a laptop that slept, a clock set back). */
  nowMs(): number;
  stopped(): boolean;
  /** One line: `repo files: <ferret id> <word>`. The word is from the closed list ({@link RetryWord}); never a refusal's text or a path. */
  log(line: string): void;
}

/** The pauses between tries (the last one repeats) and how long a ferret is tried for after an approval or a boot. */
const RETRY_PAUSES_MS: readonly number[] = [2_000, 5_000, 10_000, 20_000, 30_000];
const RETRY_FOR_MS = 180_000;
/** The loop gives up when it was armed more than this long ago by the wall clock (or the clock went back): never days later. */
const RETRY_ARMED_WITHIN_MS = 5 * 60_000;
/** A boot starts by itself only a ferret whose approval is younger than this; an older one waits for the person's button. */
const BOOT_START_WITHIN_MS = 15 * 60_000;

/** How one ferret's waiting ended, in the closed words the log keeps. */
export type RetryWord =
  | 'retrying' // the first try was refused before anything was started or written: tries go on by themselves
  | 'started'
  | 'gave-up' // 3 minutes of tries: the row still waits, the person's button starts it
  | 'needs-you' // a start that got as far as writing something failed: never tried again by itself
  | 'revoked' // the approval no longer stands: the row waits for a new one
  | 'changed-files' // the row was replaced by one for other files
  | 'skipped' // the person skipped the ask or said it is not needed: the row goes
  | 'put-off' // the person pressed Later: the tries end and the row STAYS, so the button works when the ask comes back
  | 'ask-unreadable' // the ask's state cannot be read: not started
  | 'stopped' // the person stopped the ferret
  | 'running' // it runs already (started by hand)
  | 'moved-on' // its last end is no longer this refused start
  | 'too-old'; // a boot found an approval older than {@link BOOT_START_WITHIN_MS}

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
    /**
     * Starts a ferret whose start was refused again: its resume, as the person who just approved. `started`; `refused`: the start
     * said no by its code `refused` (the only answer that can have come before a pane); `failed`: any other answer, or a throw.
     */
    resume(id: string): Promise<'started' | 'refused' | 'failed'>;
    /**
     * Where the ferret stands now: `undefined` when it is gone; `stopped`; `stoppedOnPurpose` (its end cause is "stopped");
     * `refusedStart` (its last end is a refused start); and `mark`, which differs from an earlier read when anything was
     * written to the ferret since (its state time and its count of launches).
     */
    status(id: string): Promise<
      | {
          readonly stopped: boolean;
          readonly stoppedOnPurpose: boolean;
          readonly refusedStart: boolean;
          readonly mark: string;
        }
      | undefined
    >;
  };
  /** Absent: a refused start waits for the person's button and is never tried again by itself. */
  readonly retry?: RepoFilesRetry;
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
const MOST_LEFT_OUT_REMEMBERED = 512;
/** The note of an ask that closes as approved because nothing waits for the owner's yes any more. */
const APPROVED_NOTE = 'Approved. Nothing waits for it any more.';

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

  /** The ferrets being started right now (an approval's claim or one try of the loop): two never start one ferret twice. */
  readonly #inFlight = new Set<string>();
  /** The ferrets whose start was refused before anything was written and that the loop tries again, with the key and digest they wait for. */
  readonly #pending = new Map<string, { readonly key: string; readonly digest: string }>();
  /** What each pending ferret's record looked like after the last refused try: a change since means somebody else acted on it. */
  readonly #marks = new Map<string, string>();
  /** The one loop; `#budget` is how long it has run since the last approval or boot armed it. */
  #loop: Promise<void> | undefined;
  #budget = { waited: 0, step: 0 };
  /** The wall-clock time the loop was last armed. */
  #armedAt = 0;

  /**
   * A boot: a row that was approved and never started is tried by itself, but only when its approval is younger than
   * {@link BOOT_START_WITHIN_MS}; an older one waits for the button, so a ferret never wakes days later at the owner's cost.
   */
  async boot(): Promise<void> {
    if (this.deps.retry === undefined) return;
    const file = await this.deps.state.read();
    const now = Date.parse(this.deps.now());
    const due: [string, { key: string; digest: string }][] = [];
    for (const [id, row] of Object.entries(file.waiting)) {
      const approval = (file.files[row.key] ?? []).find(held => held.digest === row.digest);
      if (approval === undefined) continue;
      // Only an age of 0 to 15 minutes: a clock that went back (a negative age) or a date that cannot be read is not young.
      const age = now - Date.parse(approval.at);
      if (!(age >= 0 && age <= BOOT_START_WITHIN_MS)) this.deps.retry.log(`repo files: ${id} too-old`);
      else due.push([id, { key: row.key, digest: row.digest }]);
    }
    this.#arm(due);
  }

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
      this.#sayLeftOut(subject.id, first.pin.leftOut);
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
   * Starts again every waiting ferret of THIS approval — the same key AND the same digest. The claim is in memory, so two approvals
   * never start one ferret twice, and the ROW STAYS in the file until the ferret started: a daemon that dies in between loses
   * nothing. A ferret that did not start keeps its row (so a later approval, the loop or a boot finds it), and an ask is closed
   * only when every ferret waiting on it started. Answers at once: what is refused before anything was written is tried again by
   * the loop, never waited for here.
   */
  async #start(key: string, digest: string): Promise<number> {
    const claimed = await this.deps.state.update(file => {
      const due = Object.entries(file.waiting).filter(
        ([id, row]) => row.key === key && row.digest === digest && !this.#inFlight.has(id),
      );
      for (const [id] of due) this.#inFlight.add(id);
      return { result: due.map(([id]) => id) };
    });
    let started = 0;
    const again: [string, { key: string; digest: string }][] = [];
    for (const id of claimed) {
      try {
        // A daemon that is stopping starts nobody else; the row stays.
        if (this.deps.retry?.stopped() === true) continue;
        // The person's own act: an ask they skipped earlier does not stop the Approve they press now.
        const word = await this.#attempt(id, key, digest, true);
        if (word === 'started') {
          started += 1;
          this.#said(id, word);
        } else if (word === 'retry') again.push([id, { key, digest }]);
        else this.#said(id, word);
      } catch {
        // A write that fails ends this ferret's try only: no other claimed row stays in flight, and the button can try this one again.
        this.#said(id, 'needs-you');
      } finally {
        this.#inFlight.delete(id);
      }
    }
    this.#arm(again);
    return started;
  }

  /**
   * ONE try of one waiting ferret, everything judged again first: the row still waits for exactly this key and digest, that
   * approval still stands, the person has not skipped the ask (an ask that cannot be read is NOT started), and the ferret is
   * stopped, not on purpose, still at the refused start nothing has been written to since. Then the start: its gate stays in
   * front of every launch as ever. `retry` is a refusal that came before anything was started or written.
   */
  async #attempt(id: string, key: string, digest: string, byPerson = false): Promise<RetryWord | 'retry'> {
    const file = await this.deps.state.read();
    const row = file.waiting[id];
    if (row === undefined || row.key !== key || row.digest !== digest) return 'changed-files';
    if (!(file.files[key] ?? []).some(held => held.digest === digest)) return 'revoked';
    if (row.ask !== undefined && !byPerson) {
      const ask = await this.deps.asks?.open?.(row.ask).catch(() => undefined);
      if (ask === 'closed') {
        await this.#drop(id, key, digest);
        return 'skipped';
      }
      // Later: the ask comes back with its button, so the row must still be there. No tries meanwhile.
      if (ask === 'later') return 'put-off';
      if (ask === undefined) return 'ask-unreadable';
    }
    const before = await this.deps.ferrets.status(id).catch(() => undefined);
    // Not known yet (the records are still loading, one could not be read): never "gone". A ferret really removed or archived is
    // withdrawn by its own change (`changed`); here the tries go on, and after 3 minutes the row still waits.
    if (before === undefined) return 'retry';
    if (!before.stopped) {
      await this.#withdraw(id, 'The ferret started without this approval, so nothing waits for it.');
      return 'running';
    }
    if (before.stoppedOnPurpose) {
      await this.#withdraw(id, 'The ferret was stopped, so nothing waits for this approval.');
      return 'stopped';
    }
    const seen = this.#marks.get(id);
    if (!before.refusedStart || (seen !== undefined && seen !== before.mark)) {
      await this.#withdraw(id, 'The ferret moved on without this approval, so nothing waits for it.');
      return 'moved-on';
    }
    const result = await this.deps.ferrets.resume(id).catch(() => 'failed' as const);
    if (result === 'started') {
      await this.#drop(id, key, digest);
      if (row.ask !== undefined)
        await this.#closeIfUnwanted(row.ask, 'Approved: the ferret starts again by itself.', 'approved');
      return 'started';
    }
    if (result === 'failed') return 'needs-you';
    // Refused: tried again only when nothing was written to the ferret by it (no pane, no cause, no state change).
    const after = await this.deps.ferrets.status(id).catch(() => undefined);
    if (after?.mark !== before.mark) return 'needs-you';
    this.#marks.set(id, after.mark);
    return 'retry';
  }

  /** Removes the row of one ferret, only while it is still the row of this key and digest. */
  async #drop(id: string, key: string, digest: string): Promise<void> {
    await this.deps.state.update(file => {
      const held = file.waiting[id];
      if (held === undefined || held.key !== key || held.digest !== digest) return { result: undefined };
      return {
        file: { ...file, waiting: Object.fromEntries(Object.entries(file.waiting).filter(([other]) => other !== id)) },
        result: undefined,
      };
    });
  }

  /** One trace per outcome: a ferret's end is logged once, never per try. */
  #said(id: string, word: RetryWord): void {
    this.#pending.delete(id);
    this.#marks.delete(id);
    this.deps.retry?.log(`repo files: ${id} ${word}`);
  }

  /** Puts ferrets in the loop and starts it when it does not run; every arming gives the whole 3 minutes again. */
  #arm(rows: readonly (readonly [string, { readonly key: string; readonly digest: string }])[]): void {
    const retry = this.deps.retry;
    if (retry === undefined || rows.length === 0) return;
    for (const [id, waiting] of rows) {
      if (!this.#pending.has(id)) retry.log(`repo files: ${id} retrying`);
      this.#pending.set(id, waiting);
    }
    this.#budget = { waited: 0, step: 0 };
    this.#armedAt = retry.nowMs();
    this.#loop ??= this.#run(retry);
  }

  async #run(retry: RepoFilesRetry): Promise<void> {
    try {
      await this.#tries(retry);
    } finally {
      // The last thing the loop does, with nothing awaited after it: rows armed from now on start a loop of their own.
      this.#loop = undefined;
    }
  }

  async #tries(retry: RepoFilesRetry): Promise<void> {
    while (this.#pending.size > 0) {
      const left = RETRY_FOR_MS - this.#budget.waited;
      if (left <= 0) break;
      const pause = Math.min(RETRY_PAUSES_MS[Math.min(this.#budget.step, RETRY_PAUSES_MS.length - 1)] ?? 30_000, left);
      this.#budget.step += 1;
      await retry.sleep(pause);
      if (retry.stopped()) return;
      this.#budget.waited += pause;
      // The loop counted its own pauses; the wall clock says how long ago it was armed (a laptop that slept, a clock set back).
      const armedFor = retry.nowMs() - this.#armedAt;
      if (!(armedFor >= 0 && armedFor <= RETRY_ARMED_WITHIN_MS)) break;
      for (const [id, waiting] of [...this.#pending]) {
        if (retry.stopped()) return;
        if (this.#inFlight.has(id)) continue;
        this.#inFlight.add(id);
        try {
          const word = await this.#attempt(id, waiting.key, waiting.digest);
          if (word !== 'retry') this.#said(id, word);
        } catch {
          this.#said(id, 'needs-you');
        } finally {
          this.#inFlight.delete(id);
        }
      }
    }
    for (const id of [...this.#pending.keys()]) this.#said(id, 'gave-up');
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

  /** What the last start of each ferret said it left out (the sentences, never a rule or a value): said again only when they change. */
  readonly #leftOutSaid = new Map<string, string>();

  /** The pin's "left out" line, ONCE per ferret and content: a ferret that is started again (or tried again by the loop) with the same files says nothing new. */
  #sayLeftOut(ferret: string, leftOut: PinLeftOut | undefined): void {
    if (leftOut === undefined) {
      this.#leftOutSaid.delete(ferret);
      return;
    }
    const sentences = leftOutSentences(leftOut).join(' ');
    if (this.#leftOutSaid.get(ferret) === sentences) return;
    // Bounded: the oldest ferret's memory goes first (it would say its line once more, which is harmless).
    if (this.#leftOutSaid.size >= MOST_LEFT_OUT_REMEMBERED)
      this.#leftOutSaid.delete(this.#leftOutSaid.keys().next().value as string);
    this.#leftOutSaid.set(ferret, sentences);
    this.deps.log?.(`Pinned repository settings of ferret ${ferret}: ${sentences}`);
  }

  /** Closes an ask when no waiting row names it any more. */
  async #closeIfUnwanted(ask: string, note: string, reason?: 'approved'): Promise<void> {
    const file = await this.deps.state.read();
    if (Object.values(file.waiting).some(row => row.ask === ask)) return;
    await this.deps.asks?.close(ask, note, reason).catch(() => undefined);
  }

  /** Drops a ferret's waiting row and closes its ask when nobody else waits on it. */
  async #withdraw(ferret: string, note: string): Promise<void> {
    this.#pending.delete(ferret);
    // What the last refused try saw is of no use to a later refusal for other files.
    this.#marks.delete(ferret);
    const withdrawn = await this.deps.state.update(file => {
      const held = file.waiting[ferret];
      if (held === undefined) return { result: undefined };
      return {
        file: { ...file, waiting: Object.fromEntries(Object.entries(file.waiting).filter(([id]) => id !== ferret)) },
        // Read in the same write that takes the row away, so nothing comes between: did the owner say yes to THESE files?
        result: { held, approved: (file.files[held.key] ?? []).some(approval => approval.digest === held.digest) },
      };
    });
    // The owner's yes to these files is what the ask was for, whatever ended the last ferret that waited on it (stopped by hand, gone):
    // it closes as approved. With no approval standing (never given, revoked, other files) it is withdrawn.
    // Its note says so too: "approved" and "without this approval" would contradict each other on the owner's agenda.
    if (withdrawn?.held.ask !== undefined)
      await this.#closeIfUnwanted(
        withdrawn.held.ask,
        withdrawn.approved ? APPROVED_NOTE : note,
        withdrawn.approved ? 'approved' : undefined,
      );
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
    // Its own start is running now (it wrote 'starting'): the attempt drops the row after a start, and keeps it after a failure.
    if (this.#inFlight.has(ferret)) return;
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
