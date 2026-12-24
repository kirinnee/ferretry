import type { TmuxCommandPort, TmuxCommandResult } from './contracts.ts';

/**
 * The tmux server lives only while a session does, so the moment the last terminal or job ends it exits — and a listing that
 * reached it as it went answers `server exited unexpectedly`. That is a race, not a failure: asked again, the server is gone
 * and holds nothing. A few tries, each a moment apart, settle it; a server that keeps saying it is still a real failure, and
 * the caller gets that answer back (never an empty list). One helper for every listing, so the two runtimes cannot drift.
 */
const SERVER_EXITED = /server exited unexpectedly/iu;

/** Asked again this many times after the first answer, this long apart. */
const SERVER_RACE_RETRIES = 4;
const SERVER_RACE_PAUSE_MS = 40;

export async function executeThroughServerExit(
  tmux: TmuxCommandPort,
  argv: readonly string[],
  pause: (ms: number) => Promise<void>,
): Promise<TmuxCommandResult> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await tmux.execute(argv);
    if (result.code === 0 || !SERVER_EXITED.test(result.stderr) || attempt >= SERVER_RACE_RETRIES) return result;
    await pause(SERVER_RACE_PAUSE_MS);
  }
}
