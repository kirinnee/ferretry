/**
 * Ends the process at once with `code`, once what was said on both channels has been written: an answer written to standard
 * output just before (a screenshot of megabytes) is never cut by the exit. A reader that is stuck must not keep the process,
 * so each channel is waited for at most {@link FLUSH_LIMIT_MS}.
 */
const FLUSH_LIMIT_MS = 2_000;

const flushed = async (stream: NodeJS.WriteStream): Promise<void> => {
  await Promise.race([new Promise<void>(resolve => stream.write('', () => resolve())), Bun.sleep(FLUSH_LIMIT_MS)]);
};

export async function exitNow(code: number): Promise<never> {
  await flushed(process.stdout);
  await flushed(process.stderr);
  process.exit(code);
}
