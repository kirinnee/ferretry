/** EXPERIMENT ONLY: a zero-delay timer is one macrotask turn, not a whole millisecond. Preloaded by the `imm` variant. */
const timer = globalThis.setTimeout;
const clear = globalThis.clearTimeout;
globalThis.setTimeout = Object.assign(
  (handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    ms === 0 ? setImmediate(handler, ...args) : timer(handler, ms, ...args),
  timer,
) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id: unknown) => {
  if (id !== null && typeof id === 'object' && (id as object).constructor?.name === 'Immediate')
    return clearImmediate(id as never);
  return clear(id as never);
}) as typeof clearTimeout;
