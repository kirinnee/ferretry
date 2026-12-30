import type { ScreenFact } from './judge.ts';

/** What the pane look of the harness seam says (`HarnessApi.observe`), as far as the judge reads it. */
export interface PaneSeen {
  readonly alive: boolean;
  readonly dead: boolean;
  readonly promptReady: boolean;
  readonly activeWork: boolean;
  readonly startupParked?: boolean | undefined;
  readonly blockingPrompt?: string | undefined;
  readonly draft?: string | undefined;
  readonly typing?: boolean | undefined;
}

/** What the turn watch recorded the pane asks (`FerretsApi.prompt`). */
interface PromptSeen {
  readonly unreadable?: true | undefined;
  readonly permissionRequest?: unknown;
  readonly dialog?: unknown;
  readonly prompt?: string | undefined;
  /** Present while the ferret's login is read as spent on a usage limit: it is not at an ordinary idle prompt. */
  readonly limit?: unknown;
}

export interface ScreenReads {
  /** One fresh read of the pane; `undefined` when it could not be made. */
  pane(): Promise<PaneSeen | undefined>;
  prompt(): Promise<PromptSeen | undefined>;
  /** Whether the harness's OWN LOG says that a turn runs; `false` for one that keeps none it can be asked of. */
  turnRuns(): Promise<boolean>;
  /** Whether the ferret's owner of questions says one is open (Conversation's `question.json`); `false` with no provider. */
  questionOpen(): Promise<boolean>;
}

/**
 * WHAT THE PANE SHOWS, FOR ONE QUESTION: `clear` only when a fresh read found it alive at a ready prompt, not working, with
 * nothing typed or being typed, no dialog, permission prompt, usage limit or open question, and no turn that the harness's log says
 * still runs: Codex takes its working line away while it writes its answer, and its pane then looks at rest. Anything in the way is `busy`; a read that
 * cannot be made, or throws, is `unknown`. Somebody merely watching the screen is no reason not to ask (Mailbox has its own
 * gates before it types).
 */
export async function readScreen(reads: ScreenReads): Promise<ScreenFact> {
  try {
    const pane = await reads.pane();
    if (pane === undefined) return 'unknown';
    if (
      !pane.alive ||
      pane.dead ||
      !pane.promptReady ||
      pane.activeWork ||
      pane.startupParked === true ||
      pane.blockingPrompt !== undefined ||
      (pane.draft !== undefined && pane.draft !== '') ||
      pane.typing === true
    )
      return 'busy';
    if (await reads.turnRuns()) return 'busy';
    const prompt = await reads.prompt();
    if (prompt === undefined || prompt.unreadable === true) return 'unknown';
    if (
      prompt.permissionRequest !== undefined ||
      prompt.dialog !== undefined ||
      prompt.prompt !== undefined ||
      prompt.limit !== undefined
    )
      return 'busy';
    return (await reads.questionOpen()) ? 'busy' : 'clear';
  } catch {
    return 'unknown';
  }
}
