import type { ModeDeps, ModeDriver } from '../../../contract/index.ts';
import { FreeDriver, PROMPT_TEXT, type FreeOptions } from './driver.ts';

export type { FreeOptions } from './driver.ts';
export { FreeDriver } from './driver.ts';

/** The prompt text exactly as upstream ships it (placeholders unfilled). */
export const FREE_PROMPT: string = PROMPT_TEXT;

/**
 * What the agent core adds to `ModeDeps` when it builds a free driver (`runAcpAgent`): the environment a command starts from
 * and the names whose values are masked. `options` (tests, embedding) still win over them.
 */
export interface FreeWiring {
  readonly shellEnv?: Readonly<Record<string, string>>;
  readonly secretVars?: readonly string[];
}

/**
 * Ferretry Free mode, a port of microsoft/FreeHand@ca0f28c: a short runtime description, ONE bash tool, and a model that
 * manages its own context by editing `transcript.json`. The agent core owns the loop and calls the driver before every model
 * call (`prepareCall`), after every turn (`afterTurn`) and when a provider refuses (`onProviderError`, `compactNow`).
 */
export function freeMode(deps: ModeDeps & FreeWiring, options: FreeOptions = {}): ModeDriver {
  const wired: FreeOptions = {
    ...(deps.shellEnv === undefined ? {} : { env: deps.shellEnv }),
    ...(deps.secretVars === undefined ? {} : { secretVars: deps.secretVars }),
  };
  return new FreeDriver(deps, { ...wired, ...options });
}
