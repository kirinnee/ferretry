/**
 * NOTHING HALF MADE STAYS. Everything a try makes on the machine (a key, a login, an open sign-in, a first ferret) is written down here by
 * NAME, never a value, before or as it is made. A try that is kept is struck out; a try that is left stays on the list until the machine has
 * really taken it away, so a lost connection or a reload in the middle only puts it off. Kept for this tab.
 */
import { z } from 'zod';
import { type Client, signedIn, undo } from './express-ops.ts';

const TrySchema = z.object({
  id: z.string(),
  login: z.string().optional(),
  secret: z.string().optional(),
  flow: z.string().optional(),
  /** The tool a sign-in is for: the page of one company never goes on with the login of another. */
  tool: z.string().optional(),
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

/**
 * The login of a sign-in a reload cut off, where the machine has it already: it is KEPT, and answered so the page goes on from it. The
 * sign-in itself is ended first; the machine looks for a saved login before it ends one. Only the last try counts, and only one that was a
 * sign-in: everything else is {@link tidyUp}'s.
 */
export async function keepSaved(client: Client, daemon: string, tool: string): Promise<string | undefined> {
  const cut = read(daemon).at(-1);
  if (cut?.flow === undefined || cut.login === undefined || cut.tool !== tool) return undefined;
  if (cut.ferret !== undefined || running.has(cut.id)) return undefined;
  // One the machine no longer knows has ended by itself, and any other refusal is met again when the try is taken away.
  await client.call('DELETE /v1/logins/sign-in/:flowId', { params: { flowId: cut.flow } }).catch(() => undefined);
  if (!(await signedIn(client, cut.login))) return undefined;
  keepTry(daemon, cut.id);
  return cut.login;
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
