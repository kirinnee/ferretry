/**
 * The `fy show sign-in` commands of one transcript row, from what Conversation's `conversation.row` slot hands a panel, and
 * which of a chat's is the newest. Only the command's checked words are read: never the script around it, never what it printed.
 */
import { z } from 'zod';

const CommandRead = z.looseObject({
  key: z.string().min(1),
  ts: z.string().optional(),
  words: z.array(z.string()),
  alone: z.boolean().optional(),
  state: z.enum(['running', 'ended', 'failed']).optional(),
});
const EntryRead = z.looseObject({ at: z.number().optional(), fyCommands: z.array(z.unknown()).optional() });

export interface SignInCommand {
  readonly key: string;
  /** What was named, in the command's own words; empty when nothing was. */
  readonly named: string;
  /** When it ran (epoch ms); 0 when nobody knows, so it is never the newest beside a dated one. */
  readonly at: number;
}

export const signInCommandsOf = (entry: unknown): readonly SignInCommand[] => {
  const row = EntryRead.safeParse(entry);
  if (!row.success) return [];
  return (row.data.fyCommands ?? []).flatMap((raw, position) => {
    const read = CommandRead.safeParse(raw);
    if (!read.success) return [];
    const { key, ts, words, alone, state } = read.data;
    const [verb, what, ...rest] = words;
    if (verb !== 'show' || what !== 'sign-in' || state === 'running') return [];
    // The command said no (an unknown name, a machine that did not answer): there is no card to promise.
    if (alone === true && state === 'failed') return [];
    // `--help` and any other switch ask for no card.
    if (rest.some(word => word.startsWith('-'))) return [];
    const ran = ts === undefined ? Number.NaN : Date.parse(ts);
    return [{ key, named: rest.join(' '), at: (Number.isNaN(ran) ? (row.data.at ?? 0) : ran) + position / 1_000 }];
  });
};

/** The newest `show sign-in` of one chat, among the ones it has drawn. */
export class NewestSignIn {
  readonly #listeners = new Set<() => void>();
  readonly #seen = new Map<string, number>();
  #newest: string | undefined;

  /** Notes a command while its row draws: the row then already knows its own place, so an old card never opens for a moment. */
  note(command: SignInCommand): void {
    this.#seen.set(command.key, command.at);
    const best = this.#newest === undefined ? undefined : this.#seen.get(this.#newest);
    if (best === undefined || command.at > best) this.#newest = command.key;
  }

  readonly newest = (): string | undefined => this.#newest;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Tells the cards that are drawn that a newer one stands below them. */
  announce(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

const NEWEST = new WeakMap<object, Map<string, NewestSignIn>>();

export const newestSignInOf = (client: object, ferret: string): NewestSignIn => {
  const chats = NEWEST.get(client) ?? new Map<string, NewestSignIn>();
  NEWEST.set(client, chats);
  const known = chats.get(ferret) ?? new NewestSignIn();
  chats.set(ferret, known);
  return known;
};
