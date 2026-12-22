/**
 * THE FERRET AS THE APP BARREL EXPORTS IT: the drawing (`ferret.tsx`, its parts and its css) is a lazy chunk, so it is not
 * in the entry chunk of an app that shows it on one page only (Onboarding's last). Until the chunk arrives an empty
 * drawing of the same box stands in its place, so nothing around it moves. The small head marks (`BrandMark`) stay eager.
 *
 * A PICTURE NEVER BREAKS A PAGE. If the chunk cannot be loaded (a tab held open across a deploy, a dropped connection),
 * the load resolves to that same empty box instead of rejecting, so nothing throws into the page's error boundary.
 */
import { type ComponentType, lazy, Suspense } from 'react';
import { cn } from '../lib/class-names.ts';
import { BOX_VIEW, emptyBoxStyle } from './box.ts';
import type { FerretProps } from './ferret.tsx';

/** The empty drawing: the Suspense fallback while loading and the whole answer when the load failed. */
function EmptyFerret({ className, size }: FerretProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn('fy-mascot', className)}
      focusable="false"
      style={{ display: 'block', overflow: 'visible', ...emptyBoxStyle(size) }}
      viewBox={BOX_VIEW}
    />
  );
}

/** A ferret whose drawing is loaded by `load` on first use (the app barrel passes the dynamic import). */
export function lazyFerret(
  load: () => Promise<{ readonly Ferret: ComponentType<FerretProps> }>,
): ComponentType<FerretProps> {
  const Drawing = lazy(async () => {
    try {
      return { default: (await load()).Ferret };
    } catch {
      return { default: EmptyFerret };
    }
  });
  return function LazyFerret(props: FerretProps) {
    return (
      <Suspense fallback={<EmptyFerret {...props} />}>
        <Drawing {...props} />
      </Suspense>
    );
  };
}
