import { type ComponentType, type ReactNode, Suspense, useMemo, useSyncExternalStore } from 'react';
import type { Standing } from '../client/inventory.ts';
import { registeredMarkdownDiffProvider } from '../connect/provides.ts';
import { AddressesShown } from '../links/own-pages.tsx';
import { ReferenceSurfaceProvider } from '../references/reference-surface.tsx';
import { useOptionalShell } from '../shell/context.tsx';
import { useViewPlace } from '../shell/view-place.tsx';

const noSubscription = (): (() => void) => () => {};

/** What a surface hands the Markdown diff: the two texts and who wrote them. */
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
}

/** What Conversation provides as `ShellProvides.markdownDiff`: a view of {@link MarkdownDiffProps}, which may suspend while it loads. */
export type MarkdownDiffProvision = ComponentType<MarkdownDiffProps>;

/**
 * THE ONE VIEW OF A RENDERED MARKDOWN DIFF (Durian's own diff viewer, `durian-diff`), for the two surfaces that have one: a
 * changed `.md` / `.dh.md` file of a pull request and of a ferret's change. Conversation provides it (it owns Durian), loaded
 * only when somebody opens Rendered on such a file, never on a first load. `fallback` is what draws until it is here, where it
 * may not draw (that machine has Conversation off, no machine, not a shell) and when it cannot (over its limit): the caller's
 * own way, which today is Before beside After.
 *
 * Nothing is lent: no reference in the text is proved or opened, and a link says its address beside its words
 * (`AddressesShown`), as for any text of strangers.
 */
export function MarkdownDiffView({
  fallback,
  ...props
}: MarkdownDiffProps & { readonly fallback: ReactNode }): ReactNode {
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
        <Suspense fallback={fallback}>
          <Provided {...props} />
        </Suspense>
      </AddressesShown>
    </ReferenceSurfaceProvider>
  );
}
