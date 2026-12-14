import type { Instant } from '@ferretry/std';
import {
  MAX_DISMISSED_SUGGESTIONS,
  MAX_SEEN_FOLDERS,
  MAX_SUGGESTIONS,
  type ProjectInfo,
  type ProjectSuggestion,
  type SuggestionsAnswer,
  type SuggestionsFile,
  type SuggestionStopReason,
} from '../../../contract/index.ts';
import { isAtOrUnder, isHomeOrAbove } from '../folders/fence.ts';
import { type SuggestBound, UNBOUNDED } from './bound.ts';
import type { SuggestScanResult } from './scan.ts';

const EMPTY: SuggestionsFile = { format: 1, dismissed: [], seen: [] };

/** How many remembered folders are looked at together when the gone ones are dropped. */
const CLEANUP_BATCH = 16;

/** The suggestions file, read and updated on one serialization chain. */
export interface SuggestionsStore {
  read(): Promise<SuggestionsFile>;
  update(change: (current: SuggestionsFile) => SuggestionsFile): Promise<void>;
}

/** Which job step a clock is asked for: the scan itself, or the housekeeping after it (each has its own time). */
type SuggestionsWork = 'scan' | 'cleanup';

export interface SuggestionsDeps {
  readonly store: SuggestionsStore;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  /** The scan itself: given the registered projects and the clock of this run, answers what it found. */
  readonly scan: (projects: readonly ProjectInfo[], bound: SuggestBound) => Promise<SuggestScanResult>;
  /** The clock of one step of one run: over when its time is up or the job was told to stop. */
  readonly bound: (signal: AbortSignal, work: SuggestionsWork) => SuggestBound;
  /** Whether a folder is still there (a remembered ferret folder that was deleted is forgotten). */
  readonly isDirectory: (path: string) => Promise<boolean>;
  /**
   * Which of the folders may be SAID: the folder's real path passes the folder explorer's whole privacy policy (not private,
   * no sign-in file in it or above it, not in a tree no project is read from), and, for a place outside the home, `outsideHome`
   * (when given) did not refuse. Called with no gate, only the privacy rules apply. A path that does not resolve is not said.
   */
  readonly visible: (paths: readonly string[], outsideHome?: () => Promise<void>) => Promise<ReadonlySet<string>>;
  readonly home: () => Promise<string>;
  readonly now: () => Instant;
  /** Asks the kernel to run the scan job now (coalesced with a running one). */
  readonly requestRun: () => void;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || path;

/**
 * What Projects suggests, held in one place: the last scan's result in memory (a scan runs at boot and when asked, as a kernel
 * job), the folders ferrets were started in and the ones put off ("Not now") in `state/projects/suggestions.json`.
 *
 * Nothing here registers anything. What a person sees is worked out when asked: the scan's result, with what has since become
 * a project taken out, what was put off (and everything inside it) taken out, and a folder a ferret was started in (that no
 * scan result covers) added. EVERY path in an answer that did not come from the scan (a remembered ferret folder, a put-off
 * folder) is judged by the folder privacy policy first, and one outside the home needs the caller's `outsideHome` gate.
 */
export class ProjectSuggestions {
  private found: SuggestScanResult | undefined;
  private scannedAt: Instant | undefined;
  private scanning = false;

  constructor(private readonly deps: SuggestionsDeps) {}

  /**
   * The kernel job's body: one scan, never throwing (a failed scan keeps the last good result). `signal` is the job's: the
   * walk, its privacy looks and the clean-up after it stop at it.
   */
  async runScan(signal: AbortSignal = new AbortController().signal): Promise<void> {
    this.scanning = true;
    try {
      const projects = await this.deps.projects();
      this.found = await this.deps.scan(projects, this.deps.bound(signal, 'scan'));
      this.scannedAt = this.deps.now();
      await this.forgetGoneFolders(this.deps.bound(signal, 'cleanup'));
    } finally {
      this.scanning = false;
    }
  }

  /** `POST .../scan`: starts a scan (or joins the one running) and answers at once. */
  async requestScan(outsideHome?: () => Promise<void>): Promise<SuggestionsAnswer> {
    this.scanning = true;
    this.deps.requestRun();
    return await this.answer(outsideHome);
  }

  /**
   * A ferret was started in the repository at `root`: remember it so it is offered (and marked "ferrets ran here"). Registers
   * nothing. A folder the privacy policy does not accept is not remembered at all.
   */
  async markSeen(root: string): Promise<void> {
    if (!(await this.deps.visible([root])).has(root)) return;
    await this.deps.store.update(file =>
      file.seen.includes(root) ? file : { ...file, seen: [...file.seen, root].slice(-MAX_SEEN_FOLDERS) },
    );
  }

  /** "Not now": the folder (and what is inside it) is no longer offered. */
  async dismiss(path: string, outsideHome?: () => Promise<void>): Promise<SuggestionsAnswer> {
    await this.deps.store.update(file =>
      file.dismissed.includes(path)
        ? file
        : { ...file, dismissed: [...file.dismissed, path].slice(-MAX_DISMISSED_SUGGESTIONS) },
    );
    return await this.answer(outsideHome);
  }

  async answer(outsideHome?: () => Promise<void>): Promise<SuggestionsAnswer> {
    const [file, projects, home] = await Promise.all([this.deps.store.read(), this.deps.projects(), this.deps.home()]);
    // Remembered paths are said only when the folder policy (and the outside-home gate) lets them be. What is hidden here
    // still hides suggestions below: filtering needs no disclosure.
    const visible = await this.deps.visible([...new Set([...file.seen, ...file.dismissed])], outsideHome);
    const owned = projects.filter(project => !isHomeOrAbove(project.path, home)).map(project => project.path);
    const isProject = (path: string): boolean => owned.some(project => isAtOrUnder(path, project));
    // Put off means the folder AND everything inside it: a ferret folder inside a put-off group never comes back as its own row.
    const putOff = (path: string): boolean => file.dismissed.some(folder => isAtOrUnder(path, folder));
    // A suggestion is gone once it is a project, or holds one (a rescan hands its other repositories out one by one).
    const open = (suggestion: Omit<ProjectSuggestion, 'ferretsRan'>): boolean =>
      !isProject(suggestion.path) &&
      !owned.some(project => isAtOrUnder(project, suggestion.path)) &&
      !putOff(suggestion.path);
    const scanned = (this.found?.suggestions ?? []).filter(open);
    const seen = file.seen.filter(path => visible.has(path) && !isProject(path));
    const marked: ProjectSuggestion[] = scanned.map(suggestion => ({
      ...suggestion,
      ferretsRan: seen.some(path => isAtOrUnder(path, suggestion.path)),
    }));
    // A folder a ferret was started in that the scan did not reach (deeper, outside the home, scan not run yet) is offered as it is.
    const extra: ProjectSuggestion[] = seen
      .filter(path => !marked.some(suggestion => isAtOrUnder(path, suggestion.path)))
      .map(path => ({
        path,
        name: nameOf(path),
        kind: 'repo' as const,
        repoCount: 1,
        repoNames: [nameOf(path)],
        ferretsRan: true,
      }))
      .filter(open);
    const ranked = [...marked, ...extra].sort(
      (a, b) => Number(b.ferretsRan) - Number(a.ferretsRan) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
    // The answer's limit is applied AFTER what was put off is taken out, so "Not now" always lets the next candidate in.
    const suggestions = ranked.slice(0, MAX_SUGGESTIONS);
    const stoppedBy: SuggestionStopReason | undefined =
      ranked.length > MAX_SUGGESTIONS ? 'suggestions' : this.found?.stoppedBy;
    return {
      suggestions,
      dismissed: file.dismissed.filter(path => visible.has(path)),
      scanning: this.scanning,
      ...(this.scannedAt === undefined ? {} : { scannedAt: this.scannedAt }),
      ...(stoppedBy === undefined ? {} : { stoppedBy }),
    };
  }

  /**
   * A remembered ferret folder that is no longer a folder is dropped, so the list never offers one that cannot be registered.
   * Only the folders ACTUALLY looked at and found gone are removed, inside the serialized update, so a folder remembered while
   * this runs is never lost. The looks are a few at a time, none starts once `bound` is spent, and one stuck call is given up on
   * (its folder stays: not proved gone).
   */
  private async forgetGoneFolders(bound: SuggestBound = UNBOUNDED): Promise<void> {
    const { seen } = await this.deps.store.read();
    const gone = new Set<string>();
    for (let at = 0; at < seen.length && !bound.expired(); at += CLEANUP_BATCH) {
      const batch = seen.slice(at, at + CLEANUP_BATCH);
      const looked = await bound.within(
        Promise.all(batch.map(async path => ({ path, there: await this.deps.isDirectory(path).catch(() => true) }))),
      );
      if (looked === undefined) break;
      for (const { path, there } of looked) if (!there) gone.add(path);
    }
    if (gone.size === 0) return;
    await this.deps.store.update(current => ({ ...current, seen: current.seen.filter(path => !gone.has(path)) }));
  }
}

export { EMPTY as EMPTY_SUGGESTIONS_FILE };
