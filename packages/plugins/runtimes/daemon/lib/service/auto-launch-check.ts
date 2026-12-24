/**
 * Whether an AUTO start of a runtime is refused, asked of the published row, and what is done when the row cannot answer.
 *
 * The check must answer: a start never goes on "unknown". But a row that is not there YET was refused at once while the
 * publish that writes it was only asked for, so the first start always lost and the same start a moment later worked. Now
 * that one publish (or the repair of a list that cannot be read) is waited for, and the row is asked for once more.
 *
 * NEVER NEST (`publication.ts`): each look is one read that has ended before anything is waited for.
 */

/**
 * The longest wait. Ferrets drops the WHOLE answer to a start after `RUNTIME_START_DEADLINE_MS` (5 s), and the login is read
 * in the same time, so a longer wait would only trade the sentence that names the way forward for one that says "too late".
 */
export const AUTO_CHECK_WAIT_MS = 3_000;

export interface AutoLaunchCheckDeps {
  /** The published row, as far as it is asked here; `undefined` when there is none. */
  readonly facts: (runtime: string) => Promise<{ readonly autoRefusal?: string } | undefined>;
  /** Whether a failed read means the list itself cannot be read: its repair was asked for by the read. */
  readonly unreadable: (error: unknown) => boolean;
  /** The ONE publish of what is missing: asked again while it runs, it is the same one. */
  readonly publish: () => Promise<void>;
  /** Ends with the next repair of the list. Taken before the read, so a repair that ends right after it is not missed. */
  readonly repaired: () => Promise<void>;
  readonly after: (ms: number, then: () => void) => () => void;
  readonly log: (sentence: string) => void;
}

/** What a look at the row found. The error itself is told to nobody: its text may hold a path, an address or worse. */
type Look = { readonly row: { readonly autoRefusal?: string } } | { readonly why: 'missing' | 'unreadable' | 'failed' };

const WHY = {
  missing: 'it had no published row yet',
  unreadable: 'the published list could not be read',
  failed: 'its published row could not be looked up',
} as const;

/** Why an auto start of the runtime is refused, `undefined` when it is not. Rejects when the check has no answer. */
export function autoLaunchCheck(deps: AutoLaunchCheckDeps): (runtime: string) => Promise<string | undefined> {
  const look = async (runtime: string): Promise<Look> => {
    try {
      const row = await deps.facts(runtime);
      return row === undefined ? { why: 'missing' } : { row };
    } catch (error) {
      return { why: deps.unreadable(error) ? 'unreadable' : 'failed' };
    }
  };
  const atMost = async (work: Promise<void>): Promise<void> => {
    let cancel = (): void => {};
    const over = new Promise<void>(resolve => {
      cancel = deps.after(AUTO_CHECK_WAIT_MS, resolve);
    });
    await Promise.race([work, over]).finally(() => cancel());
  };
  return async runtime => {
    const repaired = deps.repaired();
    const first = await look(runtime);
    if ('row' in first) return first.row.autoRefusal;
    if (first.why !== 'failed') await atMost(first.why === 'missing' ? deps.publish() : repaired);
    const last = first.why === 'failed' ? first : await look(runtime);
    deps.log(
      `an auto start of runtime ${runtime} could not be checked at once (${WHY[first.why]}): ${'row' in last ? 'it could a moment later' : 'it was refused'}`,
    );
    if ('row' in last) return last.row.autoRefusal;
    throw new Error('the published runtime could not be checked');
  };
}
