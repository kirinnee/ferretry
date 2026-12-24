/**
 * WHICH MODEL `fy new --auto` STARTS ON (`start.choose`): the first of the AUTOMATIC order (`automaticOrder`: the ready
 * models the routing prompt names and does not forbid, in its order) among the offers that agree
 * with what the caller NAMED. The caller's model and harness only narrow the offers, and its effort is never replaced, so
 * a start is either what was asked for or refused — never swapped. Nothing ready is a plain refusal that says why and
 * names the way on by hand.
 *
 * Pure: the rows `recommend` lists, and who runs on which login, in; one answer out. The order itself is written once,
 * in `recommend.ts`.
 */
import type { StartChoice, StartChooseInput } from '@ferretry/core-ferrets/contract';
import type { PackModelOption } from '../../contract/index.ts';
import { automaticOrder } from './recommend.ts';

const same = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();

/** The offers that agree with what the caller named: its model (id or label), its harness, its effort. */
function offersFor(available: readonly PackModelOption[], input: StartChooseInput): readonly PackModelOption[] {
  return available.filter(
    option =>
      (input.model === undefined || same(option.model, input.model) || same(option.modelLabel, input.model)) &&
      (input.harness === undefined || same(option.harness, input.harness)) &&
      (input.effort === undefined || option.efforts.length === 0 || option.efforts.includes(input.effort)),
  );
}

/** The sentence for "nothing could be chosen": why, from the rows, and the way on by hand. */
function nothingReady(offers: readonly PackModelOption[], bin: string, narrowed: boolean): string {
  const named = offers.filter(option => option.named !== undefined);
  const reasons = [
    ...new Set(named.flatMap(option => (option.refusal === undefined ? [] : [option.refusal.message]))),
  ].slice(0, 2);
  const skipped = offers.filter(option => option.forbidden === true).map(option => option.modelLabel);
  const why =
    offers.length === 0
      ? narrowed
        ? 'no model here matches what you named.'
        : 'no model is set up here.'
      : named.length === 0
        ? 'the routing prompt names no model that could run (a model it says never to use is never started).'
        : reasons.length === 0
          ? 'no model the routing prompt names is ready.'
          : reasons.join(' ');
  const left = skipped.length === 0 ? '' : ` Not used, because the prompt says not to: ${skipped.join(', ')}.`;
  return `${bin} new --auto could not choose a model, so nothing was started: ${why}${left} Run \`${bin} recommend\` to see every model with its start command, or name a runtime with --runtime <name>.`;
}

/**
 * @param loginOf the login a runtime signs in with, by runtime name (said in the answer, never used to start).
 */
export function chooseModel(
  available: readonly PackModelOption[],
  input: StartChooseInput,
  loginOf: (runtime: string) => string | undefined,
  bin: string,
): StartChoice {
  const offers = offersFor(available, input);
  // Each named model once, in the prompt's order: the same model on a second runtime is not a second try.
  const seen = new Set<string>();
  const order = automaticOrder(offers).filter(option => !seen.has(option.model) && seen.add(option.model));
  const candidates = order.map(option => {
    const login = loginOf(option.runtime);
    const effort = input.effort ?? option.effort;
    return {
      runtime: option.runtime,
      model: option.model,
      ...(effort === undefined ? {} : { effort }),
      why: `Chosen: ${option.modelLabel} on ${option.runtime}${login === undefined ? '' : ` (login ${login})`}: the ${
        option === order[0] ? 'first' : 'next'
      } ready model the routing prompt names.`,
    };
  });
  const [first, ...alternatives] = candidates;
  if (first === undefined)
    return {
      ok: false,
      sentence: nothingReady(offers, bin, input.model !== undefined || input.harness !== undefined),
    };
  return { ok: true, ...first, ...(alternatives.length === 0 ? {} : { alternatives }) };
}
