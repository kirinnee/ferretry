import type { LaunchOrigin } from '../../../contract/launch-origin.ts';
import {
  LOOP_START_DEADLINE_MS,
  type LoopRunMembership,
  type LoopStartAnswer,
  type LoopStartSource,
  type LoopMoneyRefusal,
} from '../../../contract/hooks/loop-start.hook.ts';

const same = (a: LoopRunMembership, b: LoopRunMembership): boolean =>
  a.task === b.task &&
  a.generation === b.generation &&
  (a.home === undefined || b.home === undefined || a.home === b.home);

/** No repair control is offered yet: name the kept work and the manual way that is available. */
export const damagedLoopMarkSentence = (folder?: string): string =>
  `This ferret's run mark is damaged, so it cannot start again. Its work is kept in ${folder ?? 'its work folder'}: start a new ferret there yourself.`;

/** The caller's own stamp cannot be escaped by naming another parent, or leaving the parent out. */
export function inheritedLoop(input: {
  readonly origin: LaunchOrigin;
  readonly parent?: string;
  readonly trusted?: LoopRunMembership;
  readonly record: (
    id: string,
  ) =>
    | { readonly loopRun?: LoopRunMembership; readonly loopRunUnreadable?: true; readonly folder?: string }
    | undefined;
}):
  | { readonly ok: true; readonly run?: LoopRunMembership }
  | { readonly ok: false; readonly sentence: string; readonly refusal?: LoopMoneyRefusal } {
  const callerRecord =
    input.origin.kind === 'agent' && input.origin.ferret !== undefined ? input.record(input.origin.ferret) : undefined;
  const parentRecord = input.parent === undefined ? undefined : input.record(input.parent);
  if (callerRecord?.loopRunUnreadable || parentRecord?.loopRunUnreadable)
    return {
      ok: false,
      refusal: { kind: 'unknown' },
      sentence: damagedLoopMarkSentence((callerRecord?.loopRunUnreadable ? callerRecord : parentRecord)?.folder),
    };
  const caller = callerRecord?.loopRun;
  const parent = parentRecord?.loopRun;
  const memberships = [caller, parent, input.trusted].filter((run): run is LoopRunMembership => run !== undefined);
  const [run] = memberships;
  if (run !== undefined && memberships.some(each => !same(each, run)))
    return { ok: false, sentence: 'This start names ferrets from different runs, so nothing was started.' };
  return { ok: true, ...(run === undefined ? {} : { run }) };
}

/** No provider work, clock, or promise for an ordinary ferret. All uncertainty inside a run refuses. */
export async function loopAdmission(input: {
  readonly ferret: string;
  readonly run?: LoopRunMembership;
  readonly by: 'start' | 'resume';
  readonly intent?: string;
  readonly source: () => LoopStartSource | undefined;
  readonly after: (ms: number, fire: () => void) => () => void;
}): Promise<LoopStartAnswer> {
  const run = input.run;
  if (run === undefined) return { allow: true };
  const controller = new AbortController();
  const unavailable = {
    allow: false as const,
    // Loops is off or late: that passes by itself, so a waiting start stays in the line. (A damaged mark above does not: it carries no `passes`.)
    refusal: { kind: 'unknown' as const, passes: true as const },
    sentence:
      'Loops could not check this run’s money, so this ferret was not started. Try again when Loops is available.',
  };
  const late = Promise.withResolvers<LoopStartAnswer>();
  const cancel = input.after(LOOP_START_DEADLINE_MS, () => {
    controller.abort();
    late.resolve(unavailable);
  });
  try {
    const source = input.source();
    if (source === undefined) return unavailable;
    const answered = Promise.resolve()
      .then(
        async () =>
          await source.admit({
            ferret: input.ferret,
            run,
            by: input.by,
            ...(input.intent === undefined ? {} : { intent: input.intent }),
            signal: controller.signal,
          }),
      )
      .catch(() => unavailable);
    const answer = await Promise.race([answered, late.promise]);
    return answer?.allow === true ||
      (answer?.allow === false && typeof answer.sentence === 'string' && answer.sentence.length > 0)
      ? answer
      : unavailable;
  } catch {
    return unavailable;
  } finally {
    cancel();
    controller.abort();
  }
}
