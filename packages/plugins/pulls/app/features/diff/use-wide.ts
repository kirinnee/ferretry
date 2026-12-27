import { createContext, type ReactNode, createElement, useContext, useSyncExternalStore } from 'react';

/** Tailwind's `lg`: from here the diff may sit in two columns. */
const WIDE = '(min-width: 1024px)';

const subscribe = (notify: () => void): (() => void) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
};

const NarrowContext = createContext(false);

/** A part of the page that is drawn in a narrow box whatever the screen is (the side panel): nothing under it goes two-column. */
export const NarrowFrame = ({ children }: { readonly children: ReactNode }) =>
  createElement(NarrowContext.Provider, { value: true }, children);

/** Whether the screen is 1024 px or wider (and not inside a {@link NarrowFrame}). Read on the first render, so the right view draws once with no switch. */
export const useWide = (): boolean => {
  const narrow = useContext(NarrowContext);
  const screenWide = useSyncExternalStore(
    subscribe,
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(WIDE).matches,
    () => false,
  );
  return !narrow && screenWide;
};
