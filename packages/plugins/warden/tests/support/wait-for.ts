/** Polls until the check passes or the time is up (real timers: integration tests only). */
export async function waitFor(
  check: () => boolean | Promise<boolean>,
  label = 'the condition',
  timeoutMs = 2_000,
  stepMs = 5,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > until) throw new Error(`waitFor: ${label} did not become true in time`);
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
}

/** The same poll for a unit test: a turn of the event loop between looks, never a timer, so no real time passes. */
export async function waitForTurns(
  check: () => boolean | Promise<boolean>,
  label = 'the condition',
  maxTurns = 20_000,
): Promise<void> {
  for (let turn = 0; !(await check()); turn += 1) {
    if (turn >= maxTurns) throw new Error(`waitForTurns: ${label} did not become true in ${maxTurns} turns`);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}
