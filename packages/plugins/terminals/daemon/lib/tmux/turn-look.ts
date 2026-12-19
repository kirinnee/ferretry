import { RUNNER_LOOK_STATUS_BYTES, RUNNER_LOOK_STATUS_LINES, type RunnerLook } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import type { PaneState } from './contracts.ts';
import { parseHarnessDialog, parseLoginEnded } from './harness-dialog.ts';
import { idlePromptShown, paneActiveWork, paneBlockingPrompt, paneShowsPermissionPrompt } from './pane.ts';
import { parsePermissionPrompt, promptDigest } from './permission-prompt.ts';

/** A digest of a text: equal texts, equal digests; the text cannot be read back from it. */
export type FrameDigest = (text: string) => string;

/** The last lines of an (already masked) frame, where a harness paints its status line, bounded from the end. */
export function statusLinesOf(visible: string): string | undefined {
  const lines = visible.replaceAll('\r\n', '\n').split('\n').slice(-RUNNER_LOOK_STATUS_LINES).join('\n');
  const bounded = lines.length > RUNNER_LOOK_STATUS_BYTES ? lines.slice(-RUNNER_LOOK_STATUS_BYTES) : lines;
  return bounded.trim() === '' ? undefined : bounded;
}

/**
 * A registered screen reader's login-ended hint, as the dialog the observer reads (`kind: 'login-ended'`, no rows, Esc only because
 * the schema wants a way out). The sentence is the reader's own fixed text, never free screen text. Needs the reader's key.
 */
function loginEndedDialogOf(sentence: string | undefined, harness: string | undefined): JsonValue | undefined {
  if (sentence === undefined || harness === undefined) return undefined;
  const dialog = { harness, kind: 'login-ended', title: sentence, options: [], escape: 'dismiss' };
  return { id: promptDigest(JSON.stringify(dialog)), ...dialog };
}

/**
 * What one frame of a ferret's pane says about its turn (today's `turnPaneEvidenceOf` over these parsers), as the
 * runner contract carries it: `Runner.look`. The frame handed in is ALREADY MASKED, so every text derived from it — a
 * dialog's words, a permission prompt's command — is masked too. Pure: values in, a value out.
 */
export function turnLookOf(pane: PaneState, digest: FrameDigest, harness?: string): RunnerLook {
  if (pane.screen !== undefined) {
    const loginEnded = loginEndedDialogOf(pane.screen.loginEnded, harness);
    return {
      frame: digest(pane.visible),
      working: pane.screen.working,
      atPrompt: !pane.dead && pane.screen.atPrompt,
      permission: false,
      ...(loginEnded === undefined ? {} : { dialog: loginEnded }),
      ...(statusLinesOf(pane.visible) === undefined ? {} : { status: statusLinesOf(pane.visible) }),
    };
  }
  const request = parsePermissionPrompt(pane.visible);
  const work = paneActiveWork(pane.visible);
  const prompt = paneBlockingPrompt(pane.visible);
  // A modal first; else Claude's ended-login line, which is a HINT only (it never blocks a send, so it is not in the modal parser).
  const dialog = parseHarnessDialog(pane.visible) ?? parseLoginEnded(pane.visible);
  const status = statusLinesOf(pane.visible);
  return {
    frame: digest(pane.visible),
    working: work !== undefined,
    ...(work === 'spinner' ? { spinnerOnly: true } : {}),
    // An idle composer holding a draft is still an idle prompt; `promptReady` (accepts a send) says no to it.
    atPrompt: pane.promptReady || (!pane.dead && idlePromptShown(pane.visible)),
    permission: request !== undefined || paneShowsPermissionPrompt(pane.visible),
    ...(prompt === undefined ? {} : { prompt }),
    ...(request === undefined ? {} : { request: request as unknown as JsonValue }),
    ...(dialog === undefined ? {} : { dialog: dialog as unknown as JsonValue }),
    ...(status === undefined ? {} : { status }),
  };
}
