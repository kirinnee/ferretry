import type { FerretId, FerretSummary } from '../../../contract/index.ts';
import type { OutdatedReason } from '../../../contract/index.ts';

/**
 * THE OUTDATED MARK ON THE FLEET LIST (today's `session/restart/outdated-view.ts` `withOutdated`, mounted at `fyd.ts`
 * with a 5 s window): puts `outdated: { reasons }` on a running ferret's summary while a restart is truly needed (the harness it runs was upgraded, a launch
 * setting the person changed), and leaves every other summary as it is — the same object.
 *
 * It is a layer over the list and the view rather than a field the registry keeps, because working it out reads the
 * ferret's launch record and the snapshot's instructions, and nothing about either moves faster than a person looks:
 * each ferret's answer is kept for `ttlMs`.
 *
 * FAIL SAFE: the mark is advice. An answer that throws (a damaged launch record, a read that fails) is "not outdated",
 * so a list never fails to load because of it, and the mark is never shown on a guess. Restarts themselves never read
 * this cache: `POST /v1/restarts` and the drain ask afresh.
 *
 * IDENTITY: the list route recognises an unchanged fleet by the identity of each summary
 * (`conditional.ts`), so the same input summary with the same reasons answers the same marked object.
 */

export interface OutdatedMarkPorts {
  /** Why this ferret truly needs a restart (`[]` = it does not, or nothing proves otherwise). */
  readonly outdated: (ferret: FerretId) => Promise<readonly OutdatedReason[]>;
  /** Milliseconds now (the kernel clock). */
  readonly nowMs: () => number;
  /** How long one ferret's answer is kept. */
  readonly ttlMs: number;
}

export interface OutdatedMark {
  /** The list with each running outdated ferret marked, in the same order. */
  list(summaries: readonly FerretSummary[]): Promise<readonly FerretSummary[]>;
  /** One summary, marked when it is running and outdated. */
  one(summary: FerretSummary): Promise<FerretSummary>;
}

const sameReasons = (left: readonly OutdatedReason[], right: readonly OutdatedReason[]) =>
  left.length === right.length &&
  left.every((reason, at) => reason.kind === right[at]?.kind && reason.words === right[at]?.words);

export function outdatedMark(ports: OutdatedMarkPorts): OutdatedMark {
  const answers = new Map<FerretId, { readonly atMs: number; readonly reasons: readonly OutdatedReason[] }>();
  const made = new WeakMap<
    FerretSummary,
    { readonly reasons: readonly OutdatedReason[]; readonly summary: FerretSummary }
  >();

  const reasonsOf = async (ferret: FerretId): Promise<readonly OutdatedReason[]> => {
    const known = answers.get(ferret);
    if (known !== undefined && ports.nowMs() - known.atMs < ports.ttlMs) return known.reasons;
    const reasons = await ports.outdated(ferret).catch((): readonly OutdatedReason[] => []);
    answers.set(ferret, { atMs: ports.nowMs(), reasons });
    return reasons;
  };

  const one = async (summary: FerretSummary): Promise<FerretSummary> => {
    // A stopped ferret has no instructions to be out of date with, and is not asked about: its answer is forgotten.
    if (summary.state === 'stopped') {
      answers.delete(summary.id);
      return summary;
    }
    const reasons = await reasonsOf(summary.id);
    if (reasons.length === 0) return summary;
    const known = made.get(summary);
    if (known !== undefined && sameReasons(known.reasons, reasons)) return known.summary;
    const marked: FerretSummary = { ...summary, outdated: { reasons: [...reasons] } };
    made.set(summary, { reasons, summary: marked });
    return marked;
  };

  return {
    list: async summaries => await Promise.all(summaries.map(one)),
    one,
  };
}
