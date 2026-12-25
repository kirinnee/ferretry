/**
 * The tries an outbox effect gets before the worker moves it to `dead` and nobody claims it again. For the asks database the
 * answer is none: an answer of the owner is never given up (a ferret that is stopped keeps it until it runs, however long that
 * is). The wait between tries stays 5 s doubling to 5 minutes (`retryAfterMs`), so a held answer costs one cheap look every five
 * minutes. Set here and passed to `openWorkerDb` by the daemon and by the test rig, so both open the database the same way.
 */
export const OUTBOX_TRIES: number = Number.MAX_SAFE_INTEGER;

/** An answer that was given up under the old limit of ten tries comes back once when it is at most this old (ms). */
export const REVIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
