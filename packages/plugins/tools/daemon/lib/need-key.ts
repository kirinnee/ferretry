/**
 * The raise key of a tool request: `tools.need:<project id>:<tool>:<round>`. The key is the plugin's own (Asks keeps keys per
 * raiser, so no ferret can write one), and it is how an answer finds what it is about without any stored table: the project and the
 * tool ride in it. A round is one ask: a later request after the first was closed is round 2 (and so on, with no ceiling: only open asks are limited, by Asks), so a closed ask is never the answer
 * to a new request.
 *
 * A request for a NEWER VERSION (TL-5) is `tools.update:<project id>:<tool>:<nixpkgs revision>:<round>`: the revision the
 * owner was shown is part of what is asked, so what an Allow applies is exactly that.
 */
const KEY =
  /^tools\.(?:need|update(?=(?::[^:]+){2}:[0-9a-f]{40}:)):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([a-z0-9][a-z0-9-]*)(?::([0-9a-f]{40}))?:([1-9][0-9]{0,8})$/u;

export const needKey = (project: string, tool: string, round: number, rev?: string): string =>
  rev === undefined
    ? `tools.need:${project}:${tool}:${String(round)}`
    : `tools.update:${project}:${tool}:${rev}:${String(round)}`;

export interface NeedAbout {
  readonly project: string;
  readonly tool: string;
  /** Present for a request for a newer version: the nixpkgs revision it names. */
  readonly rev?: string;
}

/** What a key names, or `undefined` for any other key. */
export function parseNeedKey(key: string | undefined): NeedAbout | undefined {
  const found = key === undefined ? undefined : KEY.exec(key);
  if (found === null || found === undefined) return undefined;
  // A need carries no revision and an update must: a key with the wrong one of the two is neither.
  if ((found[3] !== undefined) !== (key as string).startsWith('tools.update:')) return undefined;
  return {
    project: found[1] as string,
    tool: found[2] as string,
    ...(found[3] === undefined ? {} : { rev: found[3] }),
  };
}
