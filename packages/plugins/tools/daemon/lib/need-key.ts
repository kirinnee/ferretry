/**
 * The raise key of a tool request: `tools.need:<project id>:<tool>:<round>`. The key is the plugin's own (Asks keeps keys per
 * raiser, so no ferret can write one), and it is how an answer finds what it is about without any stored table: the project and the
 * tool ride in it. A round is one ask: a later request after the first was closed is round 2, so a closed ask is never the answer
 * to a new request.
 */
const PREFIX = 'tools.need';
const KEY =
  /^tools\.need:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([a-z0-9][a-z0-9-]*):([1-9][0-9]{0,2})$/u;

export const needKey = (project: string, tool: string, round: number): string =>
  `${PREFIX}:${project}:${tool}:${String(round)}`;

/** What a key names, or `undefined` for any other key. */
export function parseNeedKey(key: string | undefined): { readonly project: string; readonly tool: string } | undefined {
  const found = key === undefined ? undefined : KEY.exec(key);
  return found === null || found === undefined ? undefined : { project: found[1] as string, tool: found[2] as string };
}

/** The most requests of one tool for one project that are kept apart; past it a request is told to wait for the owner. */
export const MAX_NEED_ROUNDS = 20;
