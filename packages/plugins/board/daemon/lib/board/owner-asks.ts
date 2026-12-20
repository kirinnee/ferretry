/**
 * THE OWNER'S OPEN ASKS, GROUPED BY PROJECT, read once per Asks change and shared by every project and every caller (the
 * generation pattern `TaskAskLinks` uses): Asks' `in: me` list (notices left out) is read ONCE, each ferret it names is
 * looked up ONCE for the project it was stamped onto, and each ask is filed under the project of every ferret whose board it
 * is on (the ferret that raised it, or the one it is about). A board change alone never reads it again.
 *
 * A ferret that was never stamped belongs to no project here: no folder is resolved and no Git is run, so a machine with
 * thousands of asks over hundreds of ferrets costs one Asks read and one stamp lookup per ferret, whoever asks.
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

/** What the index reads: the owner's asks, and the project a ferret was stamped onto. */
export interface OwnerAsksSource {
  /** Every ask on the owner's turn, notices left out, with the ferrets whose board each is on (one read of Asks). */
  rows(): Promise<readonly (OwnerAsk & { readonly ferrets: readonly string[] })[]>;
  /** The project a ferret was stamped onto, or `undefined` for one that was never stamped. Never resolves a folder. */
  stampedProject(ferret: string): Promise<string | undefined>;
}

type Grouped = ReadonlyMap<string, readonly OwnerAsk[]>;

export class OwnerAsksByProject {
  /** Bumped by every Asks change, so a read that began before one is never kept as the answer after it. */
  private generation = 0;
  private kept: { readonly generation: number; readonly grouped: Promise<Grouped> } | undefined;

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

  private grouped(): Promise<Grouped> {
    const generation = this.generation;
    if (this.kept?.generation === generation) return this.kept.grouped;
    const grouped = this.group();
    this.kept = { generation, grouped };
    grouped.catch(() => {
      if (this.kept?.grouped === grouped) this.kept = undefined;
    });
    return grouped;
  }

  private async group(): Promise<Grouped> {
    const rows = await this.source.rows();
    const ferrets = [...new Set(rows.flatMap(row => row.ferrets))];
    const stamped = new Map(
      await Promise.all(ferrets.map(async ferret => [ferret, await this.source.stampedProject(ferret)] as const)),
    );
    const byProject = new Map<string, Map<string, OwnerAsk>>();
    for (const { ferrets: boards, ...ask } of rows) {
      for (const ferret of boards) {
        const project = stamped.get(ferret);
        if (project === undefined) continue;
        const asks = byProject.get(project) ?? new Map<string, OwnerAsk>();
        asks.set(ask.id, ask);
        byProject.set(project, asks);
      }
    }
    return new Map([...byProject].map(([project, asks]) => [project, [...asks.values()]] as const));
  }
}
