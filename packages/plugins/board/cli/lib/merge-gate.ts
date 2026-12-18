import { type BoardMergeGateResponse, formatTaskRef, prUrlParts } from '../../contract/index.ts';

/** `fy task merge-gate` exit codes past 0 (free): the merger reads anything but 0 as "do not merge". */
export const MERGE_GATE_WAITING = 1;
export const MERGE_GATE_UNREADABLE = 2;

export interface MergeGateIo {
  report(message: string): void;
  diagnostic(message: string): void;
}

/** The words for what a PR still waits on, one line per task of its merge unit: `&F20 waits on &F18 (until shipped)`, then one per earlier repo's PR of the same card: `merge AtomiCloud/zinc#12 first`. */
export function mergeGateLines(answer: Pick<BoardMergeGateResponse, 'waits' | 'repoWaits'>): readonly string[] {
  const byTask = new Map<string, string[]>();
  for (const wait of answer.waits) {
    const task = formatTaskRef(wait.card);
    byTask.set(task, [...(byTask.get(task) ?? []), `${formatTaskRef(wait.on)} (until ${wait.until})`]);
  }
  const waits = [...byTask].map(([task, blockers]) => `${task} waits on ${blockers.join(', ')}`);
  // One line per earlier repo's PR, in the project's repo order: "merge AtomiCloud/zinc#12 first".
  const first = [...new Set(answer.repoWaits.map(wait => wait.first))].map(url => {
    const pr = prUrlParts(url);
    return `merge ${pr === null ? url : `${pr.repo}#${String(pr.number)}`} first`;
  });
  return [...waits, ...first];
}

/**
 * `fy task merge-gate <pr-url>`: whether a PR may merge as far as the board's queue goes. Exit 0 and silence when it
 * may, 1 and the waits when a task it ships waits on another, 2 when the board cannot be read (the daemon is down, a
 * task is unreadable, the URL is not a PR). The merger treats 2 like 1, so it never merges what it could not check.
 */
export async function checkMergeGate(
  read: (pr: string) => Promise<BoardMergeGateResponse>,
  io: MergeGateIo,
  url: string,
): Promise<number> {
  const unreadable = (message: string): number => {
    io.diagnostic(`merge-gate: ${message}; treat it as not mergeable`);
    return MERGE_GATE_UNREADABLE;
  };
  const pr = url.trim();
  if (prUrlParts(pr) === null) return unreadable(`not a GitHub pull request URL: ${url}`);
  let answer: BoardMergeGateResponse;
  try {
    answer = await read(pr);
  } catch (error) {
    return unreadable(`could not read the board: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (answer.unreadable.length > 0) {
    return unreadable(
      `the board has tasks it cannot read (${answer.unreadable.map(id => formatTaskRef({ id })).join(', ')}), and any of them might link this PR`,
    );
  }
  const lines = mergeGateLines(answer);
  if (lines.length === 0) return 0;
  for (const line of lines) io.report(line);
  return MERGE_GATE_WAITING;
}
