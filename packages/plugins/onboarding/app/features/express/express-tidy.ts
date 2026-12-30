/**
 * NOTHING HALF MADE STAYS. Everything a try makes on the machine (a key, a login, an open sign-in, a first ferret) is written down here by
 * NAME, never a value, before or as it is made. A try that is kept is struck out; a try that is left stays on the list until the machine has
 * really taken it away, so a lost connection or a reload in the middle only puts it off. Kept for this tab.
 */
import { z } from 'zod';
import { type Client, isSaved, undo } from './express-ops.ts';

const TrySchema = z.object({
  id: z.string(),
  login: z.string().optional(),
  /** A login that was there before, which this try only signs in to: known by name, never taken away. */
  into: z.string().optional(),
  secret: z.string().optional(),
  flow: z.string().optional(),
  /** The tool a sign-in is for: the page of one company never goes on with the login of another. */
  tool: z.string().optional(),
  /** The person walked away from it. */
  left: z.boolean().optional(),
  ferret: z.string().optional(),
  start: z.object({ requestId: z.string(), payload: z.string() }).optional(),
});
export type Try = z.infer<typeof TrySchema>;

/** The tries that run right now in this page: not to be taken away. A reload forgets them, which is right: nothing goes on with them. */
const running = new Set<string>();
const keyOf = (daemon: string): string => `fy:onboarding:express:${daemon}:tries`;

const read = (daemon: string): readonly Try[] => {
  try {
    return z.array(TrySchema).parse(JSON.parse(globalThis.sessionStorage.getItem(keyOf(daemon)) ?? '[]'));
  } catch {
    return [];
  }
};
const write = (daemon: string, tries: readonly Try[]): void => {
  try {
    if (tries.length === 0) globalThis.sessionStorage.removeItem(keyOf(daemon));
    else globalThis.sessionStorage.setItem(keyOf(daemon), JSON.stringify(tries));
  } catch {
    // A tab that keeps nothing cannot tidy up later; the login is listed in Settings.
  }
};

/** Writes down what a try makes; the same try again adds to it. */
export const noteTry = (daemon: string, made: Try): void => {
  const tries = read(daemon);
  const before = tries.find(one => one.id === made.id);
  write(daemon, [...tries.filter(one => one.id !== made.id), { ...before, ...made }]);
};
/** The try goes on in this page. */
export const startTry = (daemon: string, made: Try): void => {
  running.add(made.id);
  noteTry(daemon, made);
};
/** What it made stays. */
export const keepTry = (daemon: string, id: string): void => {
  running.delete(id);
  write(
    daemon,
    read(daemon).filter(one => one.id !== id),
  );
};
/** The person left it: the next {@link tidyUp} takes it away. */
export const leaveTry = (id: string): void => {
  running.delete(id);
};

/** Written into the try as well, for a reload forgets who left what: a try the person walked away from is never gone on with. */
export const noteLeft = (daemon: string, id: string): void => {
  write(
    daemon,
    read(daemon).map(one => (one.id === id ? { ...one, left: true } : one)),
  );
};

/** A sign-in a reload cut off in the middle, and the login it is for. */
export interface CutOff {
  readonly id: string;
  readonly login: string;
  readonly flow: string;
}

/**
 * The sign-in a reload cut off on the page of `tool`, held back from the clean-up until {@link savedBy} has looked. Never one the person
 * left, never one of another company, never a key and never one with a first ferret: those are {@link tidyUp}'s.
 */
export function holdCutOff(daemon: string, tool: string): CutOff | undefined {
  const cut = read(daemon).findLast(
    one => one.tool === tool && one.left !== true && one.ferret === undefined && !running.has(one.id),
  );
  const login = cut?.login ?? cut?.into;
  if (cut?.flow === undefined || login === undefined) return undefined;
  running.add(cut.id);
  return { id: cut.id, login, flow: cut.flow };
}

/**
 * The login of a cut-off sign-in, where the machine has it. The sign-in is ended first; the machine looks for a saved login before it ends
 * one. A look that did not get through, or came while the machine still checks the login, THROWS: "could not look" is not "not there", and
 * a saved login is never taken away on it.
 */
export async function savedBy(client: Client, cut: CutOff): Promise<string | undefined> {
  // One the machine no longer knows has ended by itself, and any other refusal is met again when the try is taken away.
  await client.call('DELETE /v1/logins/sign-in/:flowId', { params: { flowId: cut.flow } }).catch(() => undefined);
  return (await isSaved(client, cut.login)) ? cut.login : undefined;
}

/**
 * Takes away what every left try made. What the machine could not take away now stays on the list for the next time. Answers whether a ferret
 * of a left try may still run. `stays` hears the login that needs the person's passkey to go: it is theirs to remove now, and is not asked
 * about again.
 */
export async function tidyUp(
  client: Client,
  daemon: string,
  stays: (login: string) => void = () => undefined,
): Promise<boolean> {
  for (const left of read(daemon)) {
    if (running.has(left.id)) continue;
    // Another try's own ferret on the same login is Express's too: that login waits for it, it is not somebody else's.
    const own = read(daemon).flatMap(one => (one.id === left.id || one.ferret === undefined ? [] : [one.ferret]));
    const done = await undo(client, left, own);
    if (done === 'stays' && left.login !== undefined) stays(left.login);
    if (done !== false) keepTry(daemon, left.id);
  }
  return read(daemon).some(left => !running.has(left.id) && (left.ferret !== undefined || left.start !== undefined));
}
