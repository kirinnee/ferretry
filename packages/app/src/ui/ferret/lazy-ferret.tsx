/**
 * THE FERRET AS THE APP BARREL EXPORTS IT: the drawing (`ferret.tsx`, its parts and its css) is a lazy chunk, so it is not
 * in the entry chunk of an app that shows it on one page only (Onboarding's last). Until the chunk arrives an empty
 * drawing of the same box stands in its place, so nothing around it moves. The small head marks (`BrandMark`) stay eager.
 */
import { lazy, Suspense } from 'react';
import { cn } from '../lib/class-names.ts';
import { BOX_VIEW, sizeStyle } from './box.ts';
import type { FerretProps } from './ferret.tsx';

const Drawing = lazy(async () => ({ default: (await import('./ferret.tsx')).Ferret }));

export function Ferret(props: FerretProps) {
  return (
    <Suspense
      fallback={
        <svg
          aria-hidden="true"
          className={cn('fy-mascot', props.className)}
          focusable="false"
          style={{ display: 'block', overflow: 'visible', ...sizeStyle(props.size) }}
          viewBox={BOX_VIEW}
        />
      }
    >
      <Drawing {...props} />
    </Suspense>
  );
}
