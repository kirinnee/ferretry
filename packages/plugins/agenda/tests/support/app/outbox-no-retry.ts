/**
 * A SCRIPTED WORLD'S QUEUE NEVER ARMS A REAL RETRY TIMER. The answer queue of the Agenda tries a failed answer again after a RANDOM pause
 * (up to a minute); a test that leaves a queue with a failing answer behind would see that timer fire inside some LATER test, now and then: the
 * red test is a different innocent one each time. A world made by a helper (a topic's daemon, an Agenda table) answers when the test says so,
 * so its queue is given timers that never run; the queue's own retry is judged in `outbox-harness.ts`, with a clock the test drives.
 */
export const NO_RETRY_TIMERS = {
  setTimer: (): unknown => undefined,
  clearTimer: (): void => undefined,
};
