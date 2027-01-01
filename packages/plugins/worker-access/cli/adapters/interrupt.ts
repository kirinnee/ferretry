/** Hears that this command is to end (Ctrl-C, or whoever started it ends it). Returns how to stop listening. */
export function heardInterrupt(hear: () => void): () => void {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, hear);
  return () => {
    for (const signal of signals) process.off(signal, hear);
  };
}
