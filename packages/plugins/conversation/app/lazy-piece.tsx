/**
 * A LAZY PIECE OF A CHAT FAILS ON ITS OWN, NOT THE CHAT'S.
 *
 * The MCP App host and the fork dialog are lazy chunks. When their fetch fails (a tab held open across a deploy, a dropped
 * connection) React rethrows the failure during render, and with nothing closer the shell's view boundary replaces the WHOLE
 * chat with its sentence. A piece that is only a side of one row must not cost the reader the conversation.
 *
 * `lazyPiece` is the one door for such a piece: the piece is loaded behind its own `Suspense` and its own boundary, so a
 * failed load draws one small inline "could not load" line where the piece would have been, and everything around it keeps
 * drawing.
 *
 * THE WAY BACK IS A RELOAD, NOT A SECOND IMPORT. A browser keeps a FAILED dynamic import in its module map per URL, so a
 * fresh `React.lazy` that imports the same chunk again is answered with the same rejection and never asks the network
 * (measured in Chrome 154 against the production chunks: a 503, then Retry, still one request). A cache-busting query is no
 * answer either: the signed release's service worker serves only the bytes its list names (docs/pwa-release-signing.md). So
 * the button says what it does, "Reload", and reloads the page at the same route: the chat comes back, and the piece loads
 * from a clean module map (or from the installed signed release).
 *
 * It catches every render error of the piece, not only a chunk error (the same choice as the shell's boundary): a piece
 * that throws while drawing is also better as one honest line than as a blank chat. The error is reported, never hidden.
 */
import {
  Component,
  type ComponentType,
  createElement,
  type ErrorInfo,
  lazy,
  type ReactNode,
  Suspense,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { flushPendingDrafts } from './composer/use-saved-draft.ts';
import { useNoticeHost } from './lazy-notice-host.tsx';

type LoadPiece<Props> = () => Promise<{ readonly default: ComponentType<Props> }>;

export interface LazyPieceOptions<Props> {
  /** What the reader lost, in the sentence "Could not load …": "the app", "the fork form". */
  readonly what: string;
  /** Drawn while the chunk is fetched. */
  readonly fallback?: ReactNode;
  /**
   * The ferret whose chat the "could not load" line is drawn in, for a piece that is a DIALOG (the fork form, drawn on the
   * page's floating surface wherever it was opened from). Its failure is a row in that chat's flow above the composer
   * (`LazyNoticeHost`), where it covers no control, instead of a card laid over the page. Absent, or with no chat for it,
   * the line stands where the piece would have drawn (the default, and what an MCP App row does).
   */
  readonly notice?: (props: Props) => string;
  /** Offers a Dismiss beside Reload when the piece is something the reader opened and can close (the fork form). */
  readonly dismiss?: (props: Props) => () => void;
}

export interface LazyPiece<Props> {
  (props: Props): ReactNode;
  /** For suites: load the piece from `next` until the returned function restores the real chunk. */
  swapLoader: (next: LoadPiece<Props>) => () => void;
  /** Fetches the chunk now and says whether it came: a caller that must report a failure itself asks before it draws. */
  preload: () => Promise<void>;
}

/**
 * Reloads the page at the same route: the one way to ask the network for a chunk whose import already failed.
 * The words typed in the last 400 ms are still waiting for their save to this device, and a reload would bring the box back
 * without them: they are written first.
 */
export const reloadPage = (): void => {
  flushPendingDrafts();
  window.location.reload();
};

interface BoundaryProps {
  readonly what: string;
  readonly notice: string | undefined;
  readonly onDismiss: (() => void) | undefined;
  readonly children: ReactNode;
}

class PieceBoundary extends Component<BoundaryProps, { readonly failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.warn(`ferretry: ${this.props.what} failed to load`, error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <FailureLine notice={this.props.notice} onDismiss={this.props.onDismiss} what={this.props.what} />;
  }
}

/** The line itself: in the chat's notice row when the piece names a chat that has one, else where the piece stands. */
function FailureLine({
  notice,
  onDismiss,
  what,
}: {
  readonly notice: string | undefined;
  readonly onDismiss: (() => void) | undefined;
  readonly what: string;
}): ReactNode {
  const host = useNoticeHost(notice);
  const line = (
    <div
      className={
        host === null ? 'fy-lazy-piece kt-chrome' : 'fy-lazy-piece kt-chrome flex flex-wrap items-center gap-sm py-2'
      }
      data-lazy-piece-failed=""
      data-lazy-piece-place={host === null ? 'inline' : 'notices'}
      role="alert"
    >
      <p>{`Could not load ${what}. Reloading brings this chat back.`}</p>
      <button className="kt-badge" data-tone="warn" onClick={reloadPage} type="button">
        Reload
      </button>
      {onDismiss === undefined ? null : (
        <button className="kt-badge" onClick={onDismiss} type="button">
          Dismiss
        </button>
      )}
    </div>
  );
  return host === null ? line : createPortal(line, host);
}

export function lazyPiece<Props extends object>(
  load: LoadPiece<Props>,
  options: LazyPieceOptions<Props>,
): LazyPiece<Props> {
  let loadNow = load;
  const fresh = () => lazy(() => loadNow());
  // The piece every instance draws: shared, so a second row does not suspend again for a chunk the first already holds.
  const shared = { current: fresh() };
  // The piece itself once `preload` has fetched it: an instance that mounts after that draws it at once. React holds a lazy piece's retry for
  // 300 ms after a fallback, so a preloaded `React.lazy` would still open late the first time.
  const ready: { current: ComponentType<Props> | null } = { current: null };

  function Piece(props: Props): ReactNode {
    // Chosen when the instance mounts and kept, so a chunk that arrives while this one is open does not swap the component under it.
    const piece = useRef<ComponentType<Props> | null>(null);
    piece.current ??= ready.current ?? shared.current;
    return (
      <PieceBoundary notice={options.notice?.(props)} onDismiss={options.dismiss?.(props)} what={options.what}>
        <Suspense fallback={options.fallback ?? null}>{createElement(piece.current, props)}</Suspense>
      </PieceBoundary>
    );
  }

  return Object.assign(Piece, {
    preload: async (): Promise<void> => {
      ready.current = (await loadNow()).default;
    },
    swapLoader: (next: LoadPiece<Props>): (() => void) => {
      loadNow = next;
      shared.current = fresh();
      ready.current = null;
      return () => {
        loadNow = load;
        shared.current = fresh();
        ready.current = null;
      };
    },
  });
}
