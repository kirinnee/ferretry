/**
 * WHEN A LINKED MACHINE BELIEVES IT WAS REVOKED (docs/relay-protocol.md §18): the daemon it proved says `4406`, twice, at
 * least ten minutes apart, with no accepted link between. Kept on disk, so a restart does not start the count again. Once
 * believed, the machine stops the ferrets it runs; one sighting stops nothing.
 */
import { z } from 'zod';

export const REVOKED_CONFIRM_MS = 10 * 60_000;

const Kept = z.strictObject({ daemonId: z.string(), since: z.number(), confirmed: z.boolean() });

export interface RevocationPorts {
  /** The note's text, or `undefined` when there is none. */
  readonly read: () => Promise<string | undefined>;
  readonly write: (text: string) => Promise<void>;
  readonly daemonId: string;
  readonly nowMs: () => number;
  readonly say: (line: string) => void;
}

export interface Revocation {
  /** The daemon said this machine's link is revoked. */
  readonly seen: () => Promise<void>;
  /** A link was accepted: whatever was seen is over. */
  readonly linked: () => Promise<void>;
  /** `sighted`: said once, nothing new may start. `believed`: said twice, what runs is stopped. */
  readonly state: () => Promise<'none' | 'sighted' | 'believed'>;
}

export function createRevocation(ports: RevocationPorts): Revocation {
  /** One change at a time: a sighting and an accepted link never write over each other. */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.then(work, work);
    turn = next.catch(() => undefined);
    return await next;
  };

  /** A note that cannot be read, or is another daemon's, is no sighting: nothing is stopped on the strength of it. */
  const kept = async (): Promise<z.infer<typeof Kept> | undefined> => {
    try {
      const parsed = Kept.safeParse(JSON.parse((await ports.read()) ?? 'null'));
      return parsed.success && parsed.data.daemonId === ports.daemonId ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    seen: async () =>
      await inTurn(async () => {
        const held = await kept();
        if (held?.confirmed === true) return;
        const now = ports.nowMs();
        // A clock that went backwards starts the count again rather than ending it early.
        const since = held === undefined || held.since > now ? now : held.since;
        const confirmed = now - since >= REVOKED_CONFIRM_MS;
        await ports.write(JSON.stringify({ daemonId: ports.daemonId, since, confirmed }));
        if (held === undefined)
          ports.say(
            'tails link: the daemon says this machine was revoked. Nothing new starts; if it still says so in ten minutes, the ferrets here are stopped.',
          );
        if (confirmed)
          ports.say('tails link: the daemon said again that this machine was revoked; stopping its ferrets.');
      }),
    linked: async () =>
      await inTurn(async () => {
        if ((await kept()) !== undefined) await ports.write('null');
      }),
    state: async () => {
      const held = await kept();
      if (held === undefined) return 'none';
      return held.confirmed ? 'believed' : 'sighted';
    },
  };
}
