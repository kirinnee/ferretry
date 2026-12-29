/**
 * The decidable half of a runtime control: what may be attempted, and against what.
 *
 * Everything here is a pure function of documents already read. Keeping it separate from the service
 * is what lets the preconditions be stated as one ordered list instead of as five `if`s buried
 * between awaits — the order is the contract, and it is checked in a test that reads like the list.
 */

import type { RuntimeControlRequest, SessionStatus, SessionView } from '../../protocol/session.ts';
import { type HarnessRuntimeSwitchRequest, isPickerQuarantined, pickerInputRefusal } from '../peers/harness.ts';
import { TERMINAL_SEND_STATUSES } from '../peers/send-lifecycle.ts';
import { type RuntimePaneObservation, SessionRuntimeError } from './types.ts';
import { byRecordedHarness, isRecordedHarness, type RecordedFamily } from '../../../../contract/index.ts';

/**
 * The refusal for a ferret whose harness this control cannot drive: only the two families here have a switch plan and a
 * catalog, so a third harness is refused by name, never planned as Claude.
 */
export function harnessRefusal(view: SessionView): SessionRuntimeError | undefined {
  return isRecordedHarness(view.config.harness) ? undefined : unsupportedHarness(view.config.harness);
}

const unsupportedHarness = (harness: string): SessionRuntimeError =>
  new SessionRuntimeError('unsupported', `this ferret's harness (${harness}) offers no runtime control here`);

const PUBLIC_REFUSED_STATUSES: ReadonlySet<SessionStatus> = new Set(['starting', 'kill_failed']);

/**
 * Why this session cannot take a control right now, or nothing.
 *
 * TWO OF THE FOUR PRECONDITIONS, and deliberately only two: these are the ones answerable from the
 * session document alone. The pane checks need an observation the caller has to go and take, and
 * taking it before the document has refused would touch tmux for a session that was never eligible.
 */
export function documentRefusal(
  view: SessionView,
  clientName: string,
  admits: 'public' | 'startup',
): SessionRuntimeError | undefined {
  // The public route shares the send window: an idle, rate-limited or declared-wait session may
  // still be at a prompt where a person can switch its runtime. Startup is different: it belongs
  // only to the lifecycle's private before-first-turn seam, so a public request cannot race that
  // picker. The pane check below is the second half of public admission and refuses a nonterminal
  // session that is actually busy.
  const admitted =
    admits === 'public'
      ? !TERMINAL_SEND_STATUSES.has(view.state.status) && !PUBLIC_REFUSED_STATUSES.has(view.state.status)
      : view.state.status === 'starting';
  if (!admitted)
    return new SessionRuntimeError(
      'refused',
      admits === 'public'
        ? `a runtime control requires a running session, and this one is ${view.state.status}`
        : `a startup runtime control requires a session that is still starting, and this one is ${view.state.status}`,
    );
  // That quarantine exists precisely to stop the daemon typing into a modal it could not identify,
  // and a retry of the control that caused it is the most likely thing to do so.
  if (isPickerQuarantined(view.state)) return new SessionRuntimeError('refused', pickerInputRefusal(clientName));
  return undefined;
}

const SWITCH_QUESTION = /^(?:Switch model|Change effort level)\?$/u;
const SWITCH_YES = /^(?:[❯›>] )?1\. Yes, switch to (\S.*)$/u;
/** The question's last line: its hint, or its second row where a pane shows no hint. */
const SWITCH_END = /^(?:enter to confirm\b.*|(?:[❯›>] )?2\. No, go back)$/iu;

/**
 * What a ferret parked on Claude Code's own question after a typed `/model` or `/effort` waits for, in words, or nothing
 * when it is not the BOTTOM of the pane. The words are only told to a person; nothing is pressed on this reading.
 */
function openSwitchQuestion(visible = ''): string | undefined {
  const lines = visible
    .trimEnd()
    .split('\n')
    .map(line => line.trim());
  const title = lines.findLastIndex(line => SWITCH_QUESTION.test(line));
  const chosen = lines.slice(title + 1).flatMap(line => SWITCH_YES.exec(line)?.[1] ?? [])[0];
  if (title === -1 || chosen === undefined || !SWITCH_END.test(lines.at(-1) ?? '')) return undefined;
  return `Claude Code asks “${lines[title]}” in this ferret’s terminal and waits for a person: press Enter there to switch to ${chosen}, or Esc to keep what it has`;
}

/** Why this pane cannot take a control right now, or nothing. */
export function paneRefusal(pane: RuntimePaneObservation): SessionRuntimeError | undefined {
  // A pane whose harness exited takes keystrokes nowhere.
  if (!pane.alive || pane.dead)
    return new SessionRuntimeError('refused', 'a runtime control requires a live harness pane');
  // `busy`, not `refused`: `/model` typed behind a running turn either vanishes or arrives as conversation, so THIS
  // service never types it. A person is told to wait (the browser's promise); a ferret changing its own settings queues it
  // for the end of its turn (`FerretSettingsService`), the one caller that knows the turn will end.
  if (!pane.promptReady)
    return new SessionRuntimeError(
      'busy',
      openSwitchQuestion(pane.visible) ??
        'a runtime control is available only while the harness is waiting at an idle prompt',
    );
  return undefined;
}

/**
 * The switch request this control asks for, in the planner's own vocabulary.
 *
 * `compact` is excluded by the TYPE rather than by a guard, because it is not a switch at all: it
 * takes no model and no effort, and the caller has already returned by the time this is reached.
 */
export function switchRequest(
  view: SessionView,
  request: Exclude<RuntimeControlRequest, { action: 'compact' }>,
): HarnessRuntimeSwitchRequest {
  return {
    harness: closedHarness(view),
    ...(request.action === 'model' && request.model !== undefined ? { model: request.model } : {}),
    ...((request.action === 'model' || request.action === 'effort') && request.effort !== undefined
      ? { effort: request.effort }
      : {}),
    ...(request.action === 'fast' ? { fast: request.fast } : {}),
  };
}

/**
 * Whether planning this switch needs the live Codex catalog read first.
 *
 * ONLY A TARGETED CODEX SWITCH. A bare picker open needs no catalog, and probing for one would make
 * the manual escape hatch fail exactly when the catalog is what is broken — which is the case the
 * escape hatch exists for.
 */
export function needsLiveCatalog(wanted: HarnessRuntimeSwitchRequest): boolean {
  return byRecordedHarness(wanted.harness, { claude: () => false, codex: () => wanted.model !== undefined });
}

/**
 * Whether a fast request needs the catalog read first, on EITHER harness: whether the model in force
 * has a fast mode, and whether it runs fast by default, are facts the catalog states. A fast switch
 * that cannot read one is refused rather than guessed, so it never types `/fast` at a model that
 * answers it with an error.
 */
export function needsFastFacts(wanted: HarnessRuntimeSwitchRequest): boolean {
  return wanted.fast !== undefined;
}

const closedHarness = (view: SessionView): RecordedFamily => {
  const harness = view.config.harness;
  if (isRecordedHarness(harness)) return harness;
  throw unsupportedHarness(harness);
};
