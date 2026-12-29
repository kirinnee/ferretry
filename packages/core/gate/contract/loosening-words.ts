import { CAPABILITY_NAMES, type CapabilityName } from './policy.ts';

/**
 * What the owner reads when an edit of `gate.yaml` allows more and waits for their yes: one plain sentence for each right and each setting, and the KEY it stands for.
 *
 * THE KEY IS WHAT A YES IS FOUND BY, never the words. When Gate has allowed a change itself, the kernel asks it about the sentences of that very save;
 * {@link looseningKeyOf} says for a WHOLE sentence which key it is, and a sentence this table does not make has none. So a word can change here without moving
 * what is allowed.
 *
 * A sentence names the STRONGEST things a right gives, not all of them. `loosening-words.test.ts` holds a route for each thing named: a right that no longer
 * opens it makes that row red. When a route opens something stronger than its right's sentence says, the sentence has to say it.
 */
type Axis = 'use' | 'configure';

const MAY = {
  fleet: {
    use: 'read your chats, write to your ferrets, stop and wake them, and work on your board',
    configure:
      'start ferrets and loops, which costs money, change your accounts, install tools and plugins, and update Ferretry',
  },
  terminal: {
    use: 'open a terminal on this computer, run anything in it, and answer what your ferrets ask',
    configure: 'set which copied secrets are pasted into which programs without asking',
  },
  browser: {
    use: 'use the browser on this computer, with everything it is signed in to',
    configure: 'change the settings for the browser',
  },
  filesystem: {
    use: 'read the files, changes and pull requests of your projects',
    configure: 'add, move and remove projects and worktrees, change files in them, and let their MCP servers run',
  },
  warden: {
    use: 'see what Warden found and start its checks',
    configure: 'change Warden, what it may spend, and overrule it',
  },
  pairing: {
    use: 'add and remove other devices, and change what each of them may do',
    configure: 'change how often a passkey is asked for and how this computer is reached, and let outside apps in',
  },
  secrets: {
    use: 'run commands with your stored secrets, let ferrets sign in to your accounts, and write on GitHub in your name',
    configure: 'show, change, delete and export stored secrets and logins, and merge pull requests',
  },
  sharing: {
    use: 'make and change registries, and share them with people',
    configure: 'make a registry public for everyone',
  },
  voice: {
    use: 'use speech on this computer',
    configure: 'install and remove what speech needs on this computer',
  },
  device: {
    use: 'see and use the phone screens of workers',
    configure: 'open and close the phones of workers',
  },
} as const satisfies Record<CapabilityName, Record<Axis, string>>;

const hours = (count: number): string => `${String(count)} ${count === 1 ? 'hour' : 'hours'}`;
const minutes = (count: number): string => `${String(count)} ${count === 1 ? 'minute' : 'minutes'}`;
const days = (count: number): string => `${String(count)} ${count === 1 ? 'day' : 'days'}`;

const SWITCHED_OFF = {
  unlockOnOpen: 'Devices no longer need a passkey to open this computer',
  stepUpOnActions: 'Changes, terminals, the browser, devices and secrets no longer ask for a passkey of their own',
} as const;

const RAISED = {
  unlockValidityHours: (to, from) => `An unlock with a passkey lasts longer: ${hours(to)}, not ${String(from)}`,
  stepUpWindowMinutes: (to, from) =>
    `One passkey covers what comes next for longer: ${minutes(to)}, not ${String(from)}`,
  deviceKeyRotationDays: (to, from) =>
    `The key of a device is replaced less often: every ${days(to)}, not every ${String(from)}`,
  idleExpiryDays: (to, from) => `A device nobody uses stays paired for longer: ${days(to)}, not ${String(from)}`,
  memberUnlockDays: (to, from) =>
    `People you share a registry with stay unlocked for longer: ${days(to)}, not ${String(from)}`,
} as const satisfies Record<string, (to: number, from: number) => string>;

const REMOTE_WARDEN = 'A Warden on another computer may reach this one';

type SwitchedOffField = keyof typeof SWITCHED_OFF;
type RaisedField = keyof typeof RAISED;
export type LooseningKey =
  | `grants.${CapabilityName}.${Axis}`
  | `security.${SwitchedOffField | RaisedField}`
  | 'warden.remote';

/** One right turned on for the devices of this machine. */
export const grantWidenedSentence = (capability: CapabilityName, axis: Axis): string =>
  `Paired devices may ${MAY[capability][axis]}`;
/** One switch that asks for a passkey, turned off. */
export const switchedOffSentence = (field: SwitchedOffField): string => SWITCHED_OFF[field];
/** One number that went up, so that a passkey is asked for less often. */
export const raisedSentence = (field: RaisedField, from: number, to: number): string => RAISED[field](to, from);
export const remoteWardenSentence = (): string => REMOTE_WARDEN;

const FIXED: ReadonlyMap<string, LooseningKey> = new Map<string, LooseningKey>([
  ...CAPABILITY_NAMES.flatMap(name =>
    (['use', 'configure'] as const).map(axis => [grantWidenedSentence(name, axis), `grants.${name}.${axis}`] as const),
  ),
  ...(Object.keys(SWITCHED_OFF) as SwitchedOffField[]).map(
    field => [SWITCHED_OFF[field], `security.${field}`] as const,
  ),
  [REMOTE_WARDEN, 'warden.remote'],
]);

/** Which right or setting a sentence of this file stands for; nothing for any other text, a longer or a shorter one included. */
export function looseningKeyOf(sentence: string): LooseningKey | undefined {
  const fixed = FIXED.get(sentence);
  if (fixed !== undefined) return fixed;
  const [to, from, ...more] = (sentence.match(/\d+/gu) ?? []).map(Number);
  if (to === undefined || from === undefined || more.length > 0) return undefined;
  const field = (Object.keys(RAISED) as RaisedField[]).find(each => RAISED[each](to, from) === sentence);
  return field === undefined ? undefined : `security.${field}`;
}
