/**
 * Put a global back EXACTLY as it was: the same own property, or none. A test that stubs `HTMLElement.prototype.scrollIntoView` and
 * then assigns the old (inherited) value back leaves an OWN property that hides what another test file stubs on `Element.prototype`
 * in the same process; one that sets `window.matchMedia = undefined` leaves a window with no media queries for every file after it.
 *
 * The one helper every test file uses for this (`tests/unit/own-property-restore.test.ts` refuses the plain form). Take it BEFORE
 * the stub:
 *
 *     const putRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
 *     HTMLElement.prototype.getBoundingClientRect = ...;   // the stub
 *     ...
 *     putRectBack();                                        // in afterEach / finally
 */
export function rememberOwn(target: object, key: PropertyKey): () => void {
  const was = Object.getOwnPropertyDescriptor(target, key);
  return () => {
    if (was === undefined) Reflect.deleteProperty(target, key);
    else Object.defineProperty(target, key, was);
  };
}
