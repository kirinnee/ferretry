/** What waits until it is near the screen is drawn at once while `draw` runs: there is no screen here, and the observer of the test's page never speaks. */
export async function nearScreen<T>(draw: () => Promise<T>): Promise<T> {
  const real = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = undefined as never;
  try {
    return await draw();
  } finally {
    globalThis.IntersectionObserver = real;
  }
}
