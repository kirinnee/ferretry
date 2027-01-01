/**
 * WHAT REACT DREW, COMMIT BY COMMIT: the door React offers to its developer tools, opened before the page's own code runs. For every commit it says
 * which components ran, whether each was new or drawn again, and what of it had changed (its props, a context, its own state). A CPU profile says how
 * long a page computed; this says for what. Only for a build with its names (`FY_REALWORLD_NAMES=1`), and it costs time itself.
 */
import type { Page } from 'playwright-core';

interface Fiber {
  readonly type: unknown;
  readonly flags: number;
  readonly alternate: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
  readonly memoizedProps: Record<string, unknown> | null;
  readonly dependencies: { readonly firstContext: Context | null } | null;
}
interface Context {
  readonly memoizedValue: unknown;
  readonly next: Context | null;
}
export interface Commit {
  readonly at: number;
  /** `<component> new`, or `<component> again (<why>)`, with how many. */
  readonly drew: Readonly<Record<string, number>>;
}

const install = (): void => {
  const commits: Commit[] = [];
  const nameOf = (type: unknown): string | undefined => {
    if (typeof type === 'function') return type.name || 'anonymous';
    if (typeof type !== 'object' || type === null) return undefined;
    const inner = type as { readonly type?: unknown; readonly render?: unknown };
    return nameOf(inner.type ?? inner.render);
  };
  const why = (now: Fiber, was: Fiber): string => {
    const props = Object.keys({ ...now.memoizedProps, ...was.memoizedProps }).filter(
      key => now.memoizedProps?.[key] !== was.memoizedProps?.[key],
    );
    let context = 0;
    let changed = false;
    for (
      let a = now.dependencies?.firstContext ?? null, b = was.dependencies?.firstContext ?? null;
      a !== null && b !== null;
      a = a.next, b = b.next
    ) {
      context += 1;
      if (a.memoizedValue !== b.memoizedValue) changed = true;
    }
    return [...props, ...(changed ? [`context of ${context}`] : [])].join(',') || 'state or parent';
  };
  const hook = {
    renderers: new Map(),
    supportsFiber: true,
    inject: () => 1,
    checkDCE: () => undefined,
    onCommitFiberUnmount: () => undefined,
    onPostCommitFiberRoot: () => undefined,
    onCommitFiberRoot: (_id: number, root: { readonly current: Fiber }) => {
      const drew: Record<string, number> = {};
      const walk = (fiber: Fiber | null): void => {
        for (let at = fiber; at !== null; at = at.sibling) {
          const name = nameOf(at.type);
          if (name !== undefined && (at.flags & 1) !== 0) {
            const key = at.alternate === null ? `${name} new` : `${name} again (${why(at, at.alternate)})`;
            drew[key] = (drew[key] ?? 0) + 1;
          }
          if (at.alternate === null || at.child !== at.alternate.child) walk(at.child);
        }
      };
      walk(root.current);
      commits.push({ at: performance.now(), drew });
    },
  };
  Object.assign(globalThis, { __REACT_DEVTOOLS_GLOBAL_HOOK__: hook, __fyCommits: commits });
};

export const watchCommits = (page: Page): Promise<void> => page.addInitScript(install).then(() => undefined);

/** The commits since the last ask. */
export const takeCommits = (page: Page): Promise<readonly Commit[]> =>
  page.evaluate(() => (globalThis as unknown as { __fyCommits: Commit[] }).__fyCommits.splice(0));
