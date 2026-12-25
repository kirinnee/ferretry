/**
 * WHICH ERRORS ARE A FILE THAT DID NOT LOAD. A view that fails to load and a view that breaks reach the same error boundary, and the
 * person should read which it was. The words of the error cannot say it (every browser has its own), but the build's import helper
 * tells the page about each failed file with the very error it then throws (`vite:preloadError`, its `payload`). So the errors
 * themselves are remembered, and the boundary asks for the one it caught.
 *
 * The event is only heard: it is never `preventDefault`ed, which would turn the failed import into an `undefined` module.
 */
const failed = new WeakSet<object>();

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/** Starts to remember them. Called once, before the first view is drawn. */
export function watchFailedLoads(target: Pick<EventTarget, 'addEventListener'>): void {
  target.addEventListener('vite:preloadError', event => {
    const { payload } = event as Event & { readonly payload?: unknown };
    if (isObject(payload)) failed.add(payload);
  });
}

export const isFailedLoad = (error: unknown): boolean => isObject(error) && failed.has(error);
