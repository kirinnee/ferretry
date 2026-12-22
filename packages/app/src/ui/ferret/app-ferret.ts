import { lazyFerret } from './lazy-ferret.tsx';

/** The mascot as the app uses it: its drawing is a lazy chunk, so it is not in the entry chunk. The one instance. */
export const Ferret = lazyFerret(() => import('./ferret.tsx'));
