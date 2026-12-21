import { DORMANT_AGENT_STATUSES } from '../../../../contract/agent-address.ts';
import type { OutdatedReason } from '../../../../contract/index.ts';
import type { SessionView } from '../../protocol/session.ts';
import type { SessionDirectorySubsystem } from '../directory/subsystem.ts';
import { createViewMemo } from '../directory/view-memo.ts';

/**
 * Puts `outdated: { reasons }` on the session views that are out of date, and leaves every other view as it is.
 *
 * It wraps the session reader at the mount rather than living inside it, because working out what a launch
 * would say now reads the ferret's launch environment — which itself reads the session — and the reader cannot
 * be allowed to call itself. The answers are kept for `ttlMs`: a list renders every ferret, a launch renders the
 * instructions, and nothing about a ferret's instructions changes faster than a person can look.
 *
 * A failure to work it out is "not outdated" — the mark is advice, and a roster that fails to load because of
 * it would be a worse defect than a mark that is missing.
 */

export interface OutdatedViewPorts {
  /** Why this ferret truly needs a restart (empty when it does not). */
  readonly outdated: (id: string) => Promise<readonly OutdatedReason[]>;
  readonly now: () => number;
  readonly ttlMs: number;
}

export function withOutdated(reader: SessionDirectorySubsystem, ports: OutdatedViewPorts): SessionDirectorySubsystem {
  const answers = new Map<string, { readonly at: number; readonly reasons: readonly OutdatedReason[] }>();
  const reasonsOf = async (id: string): Promise<readonly OutdatedReason[]> => {
    const known = answers.get(id);
    if (known !== undefined && ports.now() - known.at < ports.ttlMs) return known.reasons;
    const reasons = await ports.outdated(id).catch((): readonly OutdatedReason[] => []);
    answers.set(id, { at: ports.now(), reasons });
    return reasons;
  };
  // The answer is re-asked each `ttlMs`, so the reasons are compared by content: an unchanged answer is not a changed view.
  const memo = createViewMemo<readonly OutdatedReason[]>(
    (left, right) =>
      left.length === right.length &&
      left.every((reason, at) => reason.kind === right[at]?.kind && reason.words === right[at]?.words),
  );
  const mark = async (view: SessionView): Promise<SessionView> => {
    if (DORMANT_AGENT_STATUSES.has(view.state.status)) return view;
    const reasons = await reasonsOf(view.config.id);
    return reasons.length === 0 ? view : memo(view, reasons, () => ({ ...view, outdated: { reasons: [...reasons] } }));
  };
  return {
    list: async () => await Promise.all((await reader.list()).map(mark)),
    get: async reference => {
      const view = await reader.get(reference);
      return view === undefined ? undefined : await mark(view);
    },
  };
}
