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
import type { SuggestScanResult } from './scan.ts';

const EMPTY: SuggestionsFile = { format: 1, dismissed: [], seen: [] };

/** The suggestions file, read and updated on one serialization chain. */
export interface SuggestionsStore {
  read(): Promise<SuggestionsFile>;
  update(change: (current: SuggestionsFile) => SuggestionsFile): Promise<void>;
}

export interface SuggestionsDeps {
  readonly store: SuggestionsStore;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  /** The scan itself: given the registered projects, answers what it found. */
  readonly scan: (projects: readonly ProjectInfo[]) => Promise<SuggestScanResult>;
  /** Whether a folder is still there (a remembered ferret folder that was deleted is forgotten). */
  readonly isDirectory: (path: string) => Promise<boolean>;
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
 * a project taken out, what was put off taken out, and a folder a ferret was started in (that no scan result covers) added.
 */
export class ProjectSuggestions {
  private found: SuggestScanResult | undefined;
  private scannedAt: Instant | undefined;
  private scanning = false;

  constructor(private readonly deps: SuggestionsDeps) {}

  /** The kernel job's body: one scan, never throwing (a failed scan keeps the last good result). */
  async runScan(): Promise<void> {
    this.scanning = true;
    try {
      const projects = await this.deps.projects();
      this.found = await this.deps.scan(projects);
      this.scannedAt = this.deps.now();
      await this.forgetGoneFolders();
    } finally {
      this.scanning = false;
    }
  }

  /** `POST .../scan`: starts a scan (or joins the one running) and answers at once. */
  async requestScan(): Promise<SuggestionsAnswer> {
    this.scanning = true;
    this.deps.requestRun();
    return await this.answer();
  }

  /** A ferret was started in the repository at `root`: remember it so it is offered (and marked "ferrets ran here"). Registers nothing. */
  async markSeen(root: string): Promise<void> {
    await this.deps.store.update(file =>
      file.seen.includes(root) ? file : { ...file, seen: [...file.seen, root].slice(-MAX_SEEN_FOLDERS) },
    );
  }

  /** "Not now": the folder is no longer offered. */
  async dismiss(path: string): Promise<SuggestionsAnswer> {
    await this.deps.store.update(file =>
      file.dismissed.includes(path)
        ? file
        : { ...file, dismissed: [...file.dismissed, path].slice(-MAX_DISMISSED_SUGGESTIONS) },
    );
    return await this.answer();
  }

  async answer(): Promise<SuggestionsAnswer> {
    const [file, projects, home] = await Promise.all([this.deps.store.read(), this.deps.projects(), this.deps.home()]);
    const owned = projects.filter(project => !isHomeOrAbove(project.path, home)).map(project => project.path);
    const isProject = (path: string): boolean => owned.some(project => isAtOrUnder(path, project));
    // A suggestion is gone once it is a project, or holds one (a rescan hands its other repositories out one by one).
    const open = (suggestion: Omit<ProjectSuggestion, 'ferretsRan'>): boolean =>
      !isProject(suggestion.path) &&
      !owned.some(project => isAtOrUnder(project, suggestion.path)) &&
      !file.dismissed.includes(suggestion.path);
    const scanned = (this.found?.suggestions ?? []).filter(open);
    const seen = file.seen.filter(path => !isProject(path));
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
    const suggestions = [...marked, ...extra]
      .sort((a, b) => Number(b.ferretsRan) - Number(a.ferretsRan) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0, MAX_SUGGESTIONS);
    const stoppedBy: SuggestionStopReason | undefined = this.found?.stoppedBy;
    return {
      suggestions,
      dismissed: file.dismissed,
      scanning: this.scanning,
      ...(this.scannedAt === undefined ? {} : { scannedAt: this.scannedAt }),
      ...(stoppedBy === undefined ? {} : { stoppedBy }),
    };
  }

  /** A remembered ferret folder that is no longer a folder is dropped, so the list never offers one that cannot be registered. */
  private async forgetGoneFolders(): Promise<void> {
    const file = await this.deps.store.read();
    const alive = new Set<string>();
    for (const path of file.seen) if (await this.deps.isDirectory(path)) alive.add(path);
    if (alive.size === file.seen.length) return;
    await this.deps.store.update(current => ({ ...current, seen: current.seen.filter(path => alive.has(path)) }));
  }
}

export { EMPTY as EMPTY_SUGGESTIONS_FILE };
