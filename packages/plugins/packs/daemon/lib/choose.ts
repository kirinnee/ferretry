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
import type { StartCheckInput, StartChoice, StartChooseInput, StartVerdict } from '@ferretry/core-ferrets/contract';
import type { PackModelOption, PromptBans } from '../../contract/index.ts';
import { MAX_ROUTING_PROMPT_CHARS } from '../../contract/index.ts';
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

const count = (value: number): string => value.toLocaleString('en-US');

/**
 * Not read = no start: a prompt longer than the number it is read to (an old or hand-made text; a saved one cannot be) has bans
 * Auto never saw, so Auto starts nothing and says so. A start that NAMES a model is not touched. `undefined`: the prompt was read whole.
 */
export function unreadSentence(bans: PromptBans, input: StartChooseInput): string | undefined {
  if (input.model !== undefined) return undefined;
  if (bans.loose.length > 0)
    return `Not understood: ${bans.loose.map(words => `"${words}"`).join(', ')} (it ties to no model), so Auto starts nothing. Say which model it is about, or name a model.`;
  if (!bans.cut) return undefined;
  return `The prompt is longer than ${count(MAX_ROUTING_PROMPT_CHARS)} characters, so Auto cannot read all of it. Shorten it, or name a model.`;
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
 * THE reading of what `--auto` does, once: the ready models the prompt names and does not forbid, in its order, each model
 * once (the same model on a second runtime is not a second try). The start and the sentence
 * shown before it both come from here, so the first name in the sentence is the one that starts.
 */
function readAuto(offers: readonly PackModelOption[]): { readonly order: readonly PackModelOption[] } {
  const seen = new Set<string>();
  const order = automaticOrder(offers).filter(option => !seen.has(option.model) && seen.add(option.model));
  return { order };
}

/**
 * The one sentence shown BEFORE a start: `Auto will use A, then B. Never: C, the Astra family.` or, with nothing ready,
 * `Auto finds no ready model.` It says what the choice is now; the start decides anew and names what really started.
 */
export function autoSentence(
  available: readonly PackModelOption[],
  input: StartChooseInput,
  bans: PromptBans,
): { readonly ready: boolean; readonly sentence: string } {
  const unread = unreadSentence(bans, input);
  if (unread !== undefined) return { ready: false, sentence: unread };
  const { order } = readAuto(offersFor(available, input));
  // Every ban the prompt holds, whole: the names, the families (also one no model here has), and what was not understood.
  const banned = [
    ...bans.models.map(model => model.label),
    ...bans.families.map(family => `the ${family.slice(0, 1).toLocaleUpperCase()}${family.slice(1)} family`),
  ];
  const never = banned.length === 0 ? '' : ` Never: ${banned.join(', ')}.`;
  // A model or family the prompt ties to the owner's yes is never taken by Auto, and the line says why. A person who names it starts it as before.
  const yes = [
    ...bans.askFirst.filter(model => !bans.models.some(known => known.id === model.id)).map(model => model.label),
    ...bans.askFirstFamilies.map(family => `the ${family.slice(0, 1).toLocaleUpperCase()}${family.slice(1)} family`),
  ]
    .map(name => ` ${name}: the prompt asks for your yes first, so Auto does not take it.`)
    .join('');
  const lost =
    bans.unknown.length === 0
      ? ''
      : ` Not understood: ${bans.unknown.map(name => `"${name}"`).join(', ')} (no such model here).`;
  const cut = bans.cut ? ` Only the first ${count(MAX_ROUTING_PROMPT_CHARS)} characters of the prompt are read.` : '';
  if (order.length === 0) return { ready: false, sentence: `Auto finds no ready model.${never}${yes}${lost}${cut}` };
  return {
    ready: true,
    sentence: `Auto will use ${order.map(option => option.modelLabel).join(', then ')}.${never}${yes}${lost}${cut}`,
  };
}

/** The offers a start that named a model (and maybe a runtime or harness) means: every row of that model. */
function namedBy(available: readonly PackModelOption[], input: StartCheckInput): readonly PackModelOption[] {
  if (input.model === undefined) return [];
  return available.filter(
    option =>
      (same(option.model, input.model ?? '') || same(option.modelLabel, input.model ?? '')) &&
      (input.harness === undefined || same(option.harness, input.harness)) &&
      (input.runtime === undefined || same(option.runtime, input.runtime)),
  );
}

/** The start command to run, as the rows give it. */
const commandOf = (option: PackModelOption): string => option.command ?? '';

/**
 * THE MODEL CHECK of a ferret's start (`start.choose` → `check`): the recommendation is ADVICE. What fits is what `--auto` may take (the
 * ready models the rule names and does not hold back, `automaticOrder`), nothing narrower. A start that names no model, or a model that
 * does not fit, stops with the recommended command and the one line why; with `--bypass "<reason>"` it goes on at once and the reason is
 * kept. A blank reason is asked again. A model the rule says never to use (or only with the owner's yes) is NOT opened by a reason.
 * A rule that names no model, or Pack mode off, checks nothing. Pure: the rows in, one verdict out.
 */
export function checkModel(available: readonly PackModelOption[], input: StartCheckInput, bin: string): StartVerdict {
  // The rule names no model (and holds none back): there is nothing to check against.
  if (!available.some(option => option.named !== undefined || option.forbidden === true)) return { ok: true };
  const { order } = readAuto(available);
  const asked = namedBy(available, input);
  const fits = asked.some(option => order.some(fit => fit.model === option.model && fit.runtime === option.runtime));
  if (fits) return { ok: true };
  const reason = input.bypass?.trim();
  const best = order[0];
  const askedLabel = asked[0]?.modelLabel ?? input.model;
  const allowed = order.map(option => option.modelLabel).join(', ');
  // "Never" is the owner's: a reason does not open it. The answer names what is allowed.
  const held = asked.find(option => option.forbidden === true);
  if (held !== undefined)
    return {
      ok: false,
      sentence: `${held.modelLabel} is a model the routing rule says not to use (never, or only with the owner's yes), so nothing was started and no reason opens that. ${
        best === undefined
          ? 'No model the rule names is ready now.'
          : `Allowed now: ${allowed}. Run: ${commandOf(best)}`
      }`,
    };
  const why =
    asked.length === 0 || asked.every(option => option.named === undefined)
      ? 'the rule as it stands names it differently'
      : `${askedLabel} is not ready now: ${asked.find(option => option.refusal !== undefined)?.refusal?.message ?? 'that login is empty'}`;
  if (reason !== undefined && reason !== '')
    return {
      ok: true,
      bypassed: {
        ...(askedLabel === undefined ? {} : { asked: askedLabel }),
        ...(best === undefined ? {} : { recommended: best.modelLabel }),
        reason,
      },
    };
  const blank = input.bypass === undefined ? '' : ' --bypass needs a reason in words; a blank one is asked again.';
  const what =
    input.model === undefined
      ? 'This start names no model'
      : `${askedLabel} is not a model the routing rule recommends`;
  if (best === undefined)
    return {
      ok: false,
      sentence: `${what}, and no model the rule names is ready now (${bin} recommend lists every model). With a good reason, repeat the command with --bypass "<reason>".${blank}`,
    };
  return {
    ok: false,
    sentence: `${what}, so nothing was started. Recommended: ${best.modelLabel} (${why}). Run: ${commandOf(best)} Take it, or repeat the command with --bypass "<reason>".${blank}`,
  };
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
  const { order } = readAuto(offers);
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
