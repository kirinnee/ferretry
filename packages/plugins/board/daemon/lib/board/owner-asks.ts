/**
 * THE OWNER'S OPEN ASKS, GROUPED BY PROJECT, read once per Asks change and shared by every project and every caller (the
 * generation pattern `TaskAskLinks` uses): Asks' `in: me` list (notices left out) is read ONCE, each ferret it names is
 * resolved ONCE to its project by the board's own rule, and each ask is filed under the project of every ferret whose board it
 * is on (the ferret that raised it, or the one it is about). A board change alone never reads it again; a change of the project
 * list files the asks anew, and so does a minute count: what a ferret works in can change with no word from Asks or Projects (a
 * work tree repaired by hand), so a filing is used for {@link FILED_FOR_MS} at most.
 *
 * The cost on a machine with thousands of asks over hundreds of ferrets is one Asks read, one read of the project list and one
 * lookup per ferret, whoever asks; Git runs once per folder that was never seen (`KeptRepositories`).
 */

/** One ask waiting on the owner, as the strip needs it. */
export interface OwnerAsk {
  /** The ask's id (`A12`): one ask is one, however many boards it is on. */
  readonly id: string;
  /** The ferret whose ledger it lives on; absent for an ask no ferret raised (the Warden's). */
  readonly from?: string | undefined;
  /** The ferret a tap opens it on: the one that raised it, else the one it is about. */
  readonly ferret: string;
}

/** What the index reads: the owner's asks, and which project each ferret works in. */
export interface OwnerAsksSource {
  /** Every ask on the owner's turn, notices left out, with the ferrets whose board each is on (one read of Asks). */
  rows(): Promise<readonly (OwnerAsk & { readonly ferrets: readonly string[] })[]>;
  /** The project list as one string: it changes when a project is added, moved, removed or learns a repository. */
  projectsRevision(): Promise<string>;
  /** The project each ferret works in (the board's rule; Unfiled for one in no project). */
  projectsOf(ferrets: readonly string[]): Promise<ReadonlyMap<string, string>>;
  nowMs(): number;
}

/** How long one filing of the asks is used while nothing says it changed. */
export const FILED_FOR_MS = 5 * 60_000;

type Grouped = ReadonlyMap<string, readonly OwnerAsk[]>;

export class OwnerAsksByProject {
  /** Bumped by every Asks change, so a read that began before one is never kept as the answer after it. */
  private generation = 0;
  private kept:
    | {
        readonly generation: number;
        readonly revision: string;
        readonly until: number;
        readonly grouped: Promise<Grouped>;
      }
    | undefined;

  constructor(private readonly source: OwnerAsksSource) {}

  /** Asks changed (`asks.v2.changed`): the next read starts again. */
  invalidate(): void {
    this.generation += 1;
    this.kept = undefined;
  }

  /** The owner's open asks on this project's ferrets' boards, each once. A read that failed rejects and is not kept. */
  async of(project: string): Promise<readonly OwnerAsk[]> {
    return (await this.grouped()).get(project) ?? [];
  }

  private async grouped(): Promise<Grouped> {
    const revision = await this.source.projectsRevision();
    const generation = this.generation;
    const { kept } = this;
    const now = this.source.nowMs();
    if (kept?.generation === generation && kept.revision === revision && kept.until > now) return await kept.grouped;
    const grouped = this.group();
    this.kept = { generation, revision, until: now + FILED_FOR_MS, grouped };
    grouped.catch(() => {
      if (this.kept?.grouped === grouped) this.kept = undefined;
    });
    return await grouped;
  }

  private async group(): Promise<Grouped> {
    const rows = await this.source.rows();
    const projects = await this.source.projectsOf([...new Set(rows.flatMap(row => row.ferrets))]);
    const byProject = new Map<string, Map<string, OwnerAsk>>();
    for (const { ferrets: boards, ...ask } of rows) {
      for (const ferret of boards) {
        const project = projects.get(ferret);
        if (project === undefined) continue;
        const asks = byProject.get(project) ?? new Map<string, OwnerAsk>();
        asks.set(ask.id, ask);
        byProject.set(project, asks);
      }
    }
    return new Map([...byProject].map(([project, asks]) => [project, [...asks.values()]] as const));
  }
}
