/**
 * Which environment values stay written as they are. A CLOSED list of forms that are worthless to steal; everything else
 * is a secret, and a variable whose name speaks of a credential is one whatever it holds. It reads what a value IS, never
 * what it might be.
 */
const CREDENTIAL_NAME = /key|token|secret|pass|auth|credential|pin|code/iu;
const SWITCHES: ReadonlySet<string> = new Set(['true', 'false', 'yes', 'no', 'on', 'off', '0', '1']);
const LEVEL_OR_STAGE = /^(?:trace|debug|info|warn|warning|error|silent|production|development|test|staging)$/iu;
const SMALL_NUMBER = /^[0-9]{1,5}$/u;
/** `http(s)://host[:port]`, at most one `/` after it: no sign-in, path, query or fragment. */
const BARE_ORIGIN = /^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::[0-9]{1,5})?\/?$/iu;
const UNSEEN = /[\p{Cc}\p{Cf}]/u;

/** Whether something is at an absolute path on this machine. */
export type PathExists = (absolutePath: string) => Promise<boolean>;

async function staysWritten(name: string, value: string, exists: PathExists): Promise<boolean> {
  if (CREDENTIAL_NAME.test(name)) return false;
  if (SWITCHES.has(value) || LEVEL_OR_STAGE.test(value) || SMALL_NUMBER.test(value) || BARE_ORIGIN.test(value))
    return true;
  return value.startsWith('/') && !UNSEEN.test(value) && (await exists(value));
}

/** The variables of `env` whose values stay plain: shown in the review and written in the server as they are. */
export async function plainVariables(
  env: Readonly<Record<string, string>>,
  exists: PathExists,
): Promise<ReadonlySet<string>> {
  const judged = await Promise.all(
    Object.entries(env).map(async ([name, value]) => ((await staysWritten(name, value, exists)) ? name : undefined)),
  );
  return new Set(judged.filter(name => name !== undefined));
}
