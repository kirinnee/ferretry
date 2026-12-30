/**
 * WHERE THE PERSON'S OWN CLAUDE CODE REALLY RUNS, read from its settings' `env`: Amazon Bedrock, a gateway such as Vercel's, a key. Pure.
 *
 * Recognised by the clues the provider presets declare (`detectProvider`), and only where Claude Code would really go there: a cloud needs
 * its switch turned on (`CLAUDE_CODE_USE_BEDROCK`), anything else needs an address or a key of Claude's. An `AWS_PROFILE` that stands there
 * for the person's own scripts makes no Bedrock.
 *
 * What leaves here is a NAME and one word that tells it apart (an AWS profile's name, a gateway's host): never a value of another variable,
 * never a key, never an address with what it may carry (a user, a password, a path).
 */
import { detectProvider } from '@ferretry/plugin-logins/contract';
import type { KitFoundProvider, KitProviderRow } from '@ferretry/plugin-runtimes/contract';

/** The variables that hand Claude Code a key of its own. */
const KEYS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;
const ADDRESS = 'ANTHROPIC_BASE_URL';
const SWITCH = /^CLAUDE_CODE_USE_[A-Z]+$/u;
/** An AWS profile's name as a login may hold it (`aws-profile:<name>`). */
const PROFILE = /^[A-Za-z0-9_.+=,@-]{1,64}$/u;
/** Claude Code's own maker, spent with a key instead of a sign-in: no gateway. */
const MAKER = { id: 'anthropic-api-key', key: 'ANTHROPIC_API_KEY', name: 'Anthropic', detail: 'your API key' } as const;

/** How Claude Code reads a switch: set, and not to a "no". */
const isOn = (value: string | undefined): boolean =>
  value !== undefined && !['', '0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());

const hostOf = (value: string): string | undefined => {
  try {
    const { protocol, hostname } = new URL(value.trim());
    return (protocol === 'https:' || protocol === 'http:') && hostname !== '' ? hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
};

/** "Amazon Bedrock" of "Amazon Bedrock (AWS profile)": how it signs in is said apart. */
const nameOf = (label: string): string => label.replace(/\s*\([^()]*\)$/u, '');

export function runsOn(
  settings: Readonly<Record<string, unknown>>,
  environment: unknown,
  providers: readonly KitProviderRow[],
): KitFoundProvider | undefined {
  if (typeof environment !== 'object' || environment === null || Array.isArray(environment)) return undefined;
  const env = Object.fromEntries(
    Object.entries(environment).flatMap(([name, value]) =>
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? [[name, String(value)]]
        : [],
    ),
  );
  const found = (row: KitProviderRow | undefined, more: Omit<KitFoundProvider, 'preset' | 'name'>) =>
    row === undefined ? undefined : { preset: row.id, name: nameOf(row.label), ...more };
  const rowOf = (id: string | undefined): KitProviderRow | undefined => providers.find(row => row.id === id);

  // A cloud's switch wins over any address: Claude Code goes there and nowhere else.
  const cloud = Object.keys(env).find(name => SWITCH.test(name) && isOn(env[name]));
  if (cloud !== undefined) {
    const rows = providers.filter(row => row.detect.variables.includes(cloud));
    const clue = detectProvider(rows, env);
    // Nothing but the switch: the cloud's own tools sign it in, so it is never the row that waits for a key.
    const keyless = clue.clues.length > 1 ? undefined : rows.find(each => !each.id.endsWith('-api-key'));
    const row = keyless ?? rowOf(clue.preset);
    const profile = env.AWS_PROFILE;
    const named = profile !== undefined && row?.detect.variables.includes('AWS_PROFILE') && PROFILE.test(profile);
    return found(row, named ? { detail: `profile ${profile}` } : {});
  }

  const hasKey = KEYS.some(name => (env[name] ?? '').trim() !== '');
  // A key that comes from a command stays where it is (an import takes no setting that runs one), so it is said, not hidden.
  const lacksKey = hasKey ? {} : { lacksKey: 'apiKeyHelper' in settings ? ('command' as const) : ('none' as const) };
  const address = env[ADDRESS];
  const host = address === undefined ? undefined : hostOf(address);
  if (host !== undefined) {
    const clue = detectProvider(providers, { [ADDRESS]: address as string });
    if (clue.preset !== MAKER.id)
      return found(rowOf(clue.preset), lacksKey) ?? { name: host, detail: 'your own gateway', ...lacksKey };
  }
  // A long-lived sign-in token (`CLAUDE_CODE_OAUTH_TOKEN`) is a subscription, not a key: that login stays the terminal's.
  return (env[MAKER.key] ?? '').trim() === '' || rowOf(MAKER.id) === undefined
    ? undefined
    : { preset: MAKER.id, name: MAKER.name, detail: MAKER.detail };
}
