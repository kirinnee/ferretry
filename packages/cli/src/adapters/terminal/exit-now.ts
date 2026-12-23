import { whenWritten } from './console-io.ts';

/**
 * Ends the process at once with `code`, once what was said through the terminal port has been written: an answer written to
 * standard output just before (a screenshot of megabytes) is never cut by the exit. Bun reports an empty write as done
 * before the big write ahead of it, so the port counts its own writes (`whenWritten`). A reader that is stuck must not keep
 * the process: it is waited for at most {@link FLUSH_LIMIT_MS}.
 */
const FLUSH_LIMIT_MS = 2_000;

export async function exitNow(code: number): Promise<never> {
  await whenWritten(FLUSH_LIMIT_MS);
  process.exit(code);
}
