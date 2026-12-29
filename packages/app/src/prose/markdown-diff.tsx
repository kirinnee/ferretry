import {
  Component,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
  Suspense,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { Standing } from '../client/inventory.ts';
import { registeredMarkdownDiffProvider } from '../connect/provides.ts';
import { AddressesShown } from '../links/own-pages.tsx';
import { ReferenceSurfaceProvider } from '../references/reference-surface.tsx';
import { useOptionalShell } from '../shell/context.tsx';
import { useViewPlace } from '../shell/view-place.tsx';

const noSubscription = (): (() => void) => () => {};

/** What a surface hands the Markdown diff: the two texts, who wrote them, and what to draw where the viewer cannot. */
export interface MarkdownDiffProps {
  /** The old text; `undefined` when the file did not exist before (an added file). */
  readonly oldText: string | undefined;
  /** The new text; `undefined` when the file is gone (a deleted file). */
  readonly newText: string | undefined;
  /**
   * `stranger`: the text of a pull request. `own`: the text of a ferret's change. NEITHER may ask the network, run a part or open
   * an address that acts: the viewer is built from ONE set of options that holds that for both (`hypermedia/md-diff-options.ts`);
   * `stranger` is the narrower of the two (no part is drawn but as its words, however the chat would draw it).
   */
  readonly trust: 'stranger' | 'own';
  /** `split` when there is room to draw the two sides beside each other (the viewer folds to one column on a narrow box by itself). */
  readonly mode: 'split' | 'unified';
  /** The surface's own view of the same change: drawn where the viewer cannot (a file over its limit, a viewer that did not load or threw). */
  readonly fallback: ReactNode;
}

/** What Conversation provides as `ShellProvides.markdownDiff`: a view of {@link MarkdownDiffProps}, which may suspend while it loads. */
export type MarkdownDiffProvision = ComponentType<MarkdownDiffProps>;

/**
 * A VIEWER THAT FAILS DRAWS THE SURFACE'S OWN VIEW, NEVER AN EMPTY PAGE. Its file may not load (no network, an app from before an update:
 * `lazyComponent` throws), and the comparing of a stranger's text may throw. The nearest boundary above is the whole page's, which would
 * say "stopped working on this screen" instead of the pull request. This one draws `fallback`, says why in one line, and for a throw of the comparing tries again
 * when the text is another. A viewer FILE that did not load stays failed until the app is loaded again (`lazyComponent` keeps the failed load), so the line says that.
 */
class ViewerBoundary extends Component<
  {
    readonly oldText: string | undefined;
    readonly newText: string | undefined;
    readonly fallback: ReactNode;
    readonly children: ReactNode;
  },
  { readonly failed: boolean; readonly oldText: string | undefined; readonly newText: string | undefined }
> {
  override state = { failed: false, oldText: this.props.oldText, newText: this.props.newText };

  static getDerivedStateFromError(): { failed: true } {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: { readonly oldText: string | undefined; readonly newText: string | undefined },
    state: { readonly oldText: string | undefined; readonly newText: string | undefined },
  ): { failed: false; oldText: string | undefined; newText: string | undefined } | null {
    // A new text tries again.
    return props.oldText === state.oldText && props.newText === state.newText
      ? null
      : { failed: false, oldText: props.oldText, newText: props.newText };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.warn(
      'ferretry: the Markdown diff viewer stopped; the plain view stands instead',
      error,
      info.componentStack,
    );
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div data-md-diff-failed="">
        <p className="m-0 px-3 py-1 text-meta text-muted" role="status">
          The rendered diff could not be drawn here (if the app was updated meanwhile, load it again). Each side is
          shown as it is; open Code to see what changed.
        </p>
        {this.props.fallback}
      </div>
    );
  }
}

/**
 * THE ONE VIEW OF A RENDERED MARKDOWN DIFF (Durian's own diff viewer, `durian-markdown/diff`), for the two surfaces that have one: a
 * changed `.md` / `.dh.md` file of a pull request and of a ferret's change. Conversation provides it (it owns Durian), loaded
 * only when somebody opens Rendered on such a file, never on a first load. `fallback` is what draws until it is here, where it
 * may not draw (that machine has Conversation off, no machine, not a shell) and when it cannot (over its limit, did not load, threw): the
 * caller's own way, which today is Before beside After.
 *
 * Nothing is lent: no reference in the text is proved or opened, and a link says its address beside its words
 * (`AddressesShown`), as for any text of strangers.
 */
export function MarkdownDiffView(props: MarkdownDiffProps): ReactNode {
  const { fallback } = props;
  const runtime = useOptionalShell()?.runtime;
  const daemon = useViewPlace()?.daemon;
  const surfaces = runtime?.surfaces;
  const provider = useMemo(
    () => (surfaces === undefined ? undefined : registeredMarkdownDiffProvider(surfaces)),
    [surfaces],
  );
  const read = (): Standing['state'] | undefined =>
    runtime === undefined || provider === undefined || daemon === undefined
      ? undefined
      : runtime.standing(daemon, provider.plugin).state;
  const standing = useSyncExternalStore(runtime?.subscribe ?? noSubscription, read, read);
  const Provided = standing === 'allowed' ? provider?.markdownDiff : undefined;
  if (Provided === undefined) return fallback;
  return (
    <ReferenceSurfaceProvider surface={{}}>
      <AddressesShown>
        <ViewerBoundary fallback={fallback} newText={props.newText} oldText={props.oldText}>
          <Suspense
            fallback={
              <>
                <p className="m-0 px-3 py-1 text-meta text-muted" data-md-diff-loading="" role="status">
                  Loading the view
                </p>
                {fallback}
              </>
            }
          >
            <Provided {...props} />
          </Suspense>
        </ViewerBoundary>
      </AddressesShown>
    </ReferenceSurfaceProvider>
  );
}
