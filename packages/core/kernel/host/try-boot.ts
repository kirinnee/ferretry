import { HOSTED_APP_ORIGIN } from '../contract/hosted-app.ts';
import { PREVIEW_MARKER_NAME, TRY_INSTANCE, tryBootRefusal } from '../contract/try-instance.ts';

/**
 * Whether this daemon may start where it is: always, unless it is a TEST build (try or preview), which starts only in a `fy-try` container or as the preview (origin, port 7457 and FY_PREVIEW_INSTANCE=1).
 * The answer is a sentence (the boot is refused with exit 78) or `undefined`. A normal build never looks at its
 * environment here: `TRY_INSTANCE` is a compile-time `false` there.
 */
export function tryBootRefusalFor(env: Readonly<Record<string, string | undefined>>, port: number): string | undefined {
  if (!TRY_INSTANCE) return undefined;
  return tryBootRefusal({ origin: HOSTED_APP_ORIGIN, port, slot: env.FY_TRY_SLOT, preview: env[PREVIEW_MARKER_NAME] });
}

/** The exit a refused try boot ends with (`EX_CONFIG`, as every other refused boot). */
const TRY_BOOT_REFUSED_EXIT = 78;

/** Says the refusal on stderr and returns the exit code, or returns `undefined` when this daemon may start. */
export function refuseTryBoot(
  env: Readonly<Record<string, string | undefined>>,
  port: number,
  daemonName: string,
  write: (text: string) => unknown = text => process.stderr.write(text),
): number | undefined {
  const sentence = tryBootRefusalFor(env, port);
  if (sentence === undefined) return undefined;
  write(`${daemonName}: ${sentence}\n`);
  return TRY_BOOT_REFUSED_EXIT;
}
