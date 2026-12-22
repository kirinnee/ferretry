/**
 * A DEAD LAZY CHUNK MUST NOT BE ABLE TO BLANK THE WHOLE APP.
 *
 * Ported from kteam `ui/src/components/ChunkErrorBoundary.tsx`.
 *
 * WHAT WENT WRONG WITHOUT THIS (kteam's Stage E drill, 62/65). A tab held open
 * across four deploys has its generation's cache pruned. It navigates to a
 * session, the chat chunk's URL is gone from cache AND server, and the dynamic
 * import rejects. Everything the update hook does then works exactly as designed
 * — `vite:preloadError` fires, `preventDefault()` stops the unhandled rejection,
 * the chip is raised in RECOVERY wording — and the reader still ends up on a
 * permanently blank document, because React unmounts the whole root and takes
 * the chip down with it. Measured at the failure point: `#root.children.length
 * === 0`, `document.body.innerText === ""`, `chip: null`.
 *
 * The mechanism is that `preventDefault()` does not make the failure go away —
 * it moves where the failure surfaces. Vite's preload helper treats a
 * default-prevented `vite:preloadError` as handled and RESOLVES the import with
 * `undefined` instead of rethrowing, which is what keeps the GLOBAL
 * unhandled-rejection surface quiet. The lazy factory then throws on that
 * `undefined`, so the promise `React.lazy` is waiting on rejects after all,
 * React rethrows that error during render, and — with no error boundary anywhere
 * in the tree — React's documented response to an uncaught render error is to
 * unmount the entire root. So the one UI element that exists to rescue this
 * exact situation was being destroyed by the event that raises it. This boundary
 * is the missing half: a preload-error watch handles the preload-path failure,
 * this handles the render-time rethrow. They are a pair, not alternatives.
 *
 * WHY IT CATCHES EVERYTHING RATHER THAN SNIFFING FOR CHUNK ERRORS.
 * The obvious refinement — only swallow errors whose message matches Vite's
 * "Failed to fetch dynamically imported module" — would MISS the very failure
 * this exists for. Vite's own message never reaches React: what reaches the
 * boundary is whatever the lazy factory throws on the `undefined` it was handed
 * instead. A hardened factory checks for it and throws a named error; an
 * unhardened one throws the TypeError from reading a property off `undefined` —
 * which is what the drill recorded verbatim, `Cannot read properties of
 * undefined (reading 'SessionChatPage')`. Nothing in either message says
 * "chunk". So: catch-all, and a broken pane carrying an honest reload offer
 * beats a blank root in every case, including a genuine render bug.
 * `componentDidCatch` still reports the error and the component stack, so dev
 * surfaces keep it.
 */

import { RefreshCw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { EmptyFerret } from './empty-ferret.tsx';

export interface ChunkErrorBoundaryProps {
  /**
   * Raised once, when an error is caught. Wired to the update hook's
   * never-downgrade recovery raise, so the app-bar chip (and, on a phone with
   * the bar suppressed, the compact recovery band) comes up through the same
   * tested path a `vite:preloadError` uses.
   */
  readonly onChunkError: (error: unknown) => void;
  /**
   * Called when a page renders cleanly after a CHANGE — a new `resetKey`, or the
   * page this boundary had failed on being replaced — so the app-bar chip can be
   * withdrawn once the tab has shown it is not stuck. Never on first mount: a
   * pane that has only ever worked has nothing to withdraw, and must not clear a
   * failure raised elsewhere before anything was tried again.
   */
  readonly onRecovered?: () => void;
  /**
   * The chip's own action — the service-worker update's `applyUpdate`. Passed in
   * rather than reimplemented here so the fallback button takes the SAME guarded
   * no-waiter branch: one reload per press, no `SKIP_WAITING` posted to a
   * registration that has no waiter, no reload loop.
   */
  readonly onReload: () => void;
  /**
   * Where the caught error is reported. Injected so a suite can prove the
   * boundary reports rather than swallows, without a global console stub.
   */
  readonly onReport?: (message: string, error: unknown, componentStack: string | null | undefined) => void;
  /**
   * Which page the pane is showing. A change clears a caught failure, so one page that cannot render — a
   * chat holding a message that throws — leaves every OTHER page reachable instead of turning the whole
   * app into the same dead end until a reload. The same page keeps its failure: it would only throw again.
   */
  readonly resetKey?: string;
  readonly children: ReactNode;
}

interface ChunkErrorBoundaryState {
  readonly failed: boolean;
}

export class ChunkErrorBoundary extends Component<ChunkErrorBoundaryProps, ChunkErrorBoundaryState> {
  override state: ChunkErrorBoundaryState = { failed: false };

  /**
   * React's state-only half of the catch: it runs during the re-render that
   * follows the throw, so it must be pure. The error itself is handled in
   * `componentDidCatch`, which is allowed side effects.
   */
  static getDerivedStateFromError(): ChunkErrorBoundaryState {
    return { failed: true };
  }

  override componentDidUpdate(previous: ChunkErrorBoundaryProps, before: ChunkErrorBoundaryState): void {
    const changed = previous.resetKey !== this.props.resetKey;
    if (this.state.failed) {
      if (changed) this.setState({ failed: false });
      return;
    }
    // Committed without a throw: either a new page drew, or the page that replaced
    // a failed one did. A child that throws in this same pass never gets here —
    // the boundary commits as failed instead, and `componentDidCatch` re-raises.
    if (changed || before.failed) this.props.onRecovered?.();
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    // Reported, not swallowed: a genuine render bug lands here too, and a
    // boundary that hides it is worse than the crash it prevents.
    const report = this.props.onReport ?? ((message, caught, stack) => console.warn(message, caught, stack));
    report('ferretry: a pane failed to render', error, info?.componentStack);
    this.props.onChunkError(error);
  }

  override render(): ReactNode {
    // NOTHING WRAPS A HEALTHY CHILD. The boundary is mounted around every pane
    // for the app's life, so on the overwhelmingly common path it must be
    // exactly transparent — no extra element, no layout box, no styling.
    if (!this.state.failed) return this.props.children;

    // Fills the pane the way the chunk loading fallback does, so the shell does
    // not shift, and announces itself: `role="alert"` is the assertive
    // counterpart of the loading fallback's `role="status"` — this is not
    // progress, it is a dead end with one way out.
    return (
      <div
        role="alert"
        className="fy-room flex h-full min-h-0 w-full flex-col items-center justify-center gap-2 px-panel text-center"
      >
        <EmptyFerret kind="page" pose="worried" />
        {/*
          NEUTRAL ABOUT THE CAUSE, ON PURPOSE. This boundary catches every render
          error, not only a pruned chunk (see the header), so naming a cause here
          — "removed by a newer deploy" — would be a confident lie in the cases
          where it is a plain render bug. What IS true of every error that
          reaches this point: this page did not load, and a reload is the only
          thing the reader can do about it.
        */}
        <p className="text-[13px] text-muted">This page failed to load — reload to recover.</p>
        <button
          type="button"
          onClick={this.props.onReload}
          className="kt-badge items-center gap-xs hover:text-fg"
          data-tone="warn"
        >
          <RefreshCw size={11} aria-hidden="true" />
          Reload to recover
        </button>
      </div>
    );
  }
}
