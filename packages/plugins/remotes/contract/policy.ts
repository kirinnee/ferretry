import { cap } from '@ferretry/core-gate/contract';

/**
 * Closes a link can end with. `4403` is the same refusal the relay protocol gives a device that is no longer paired
 * (docs/relay-protocol.md §14), so a worker's reconnect logic treats "revoked" as one thing wherever it hears it.
 */
export const LINK_CLOSES = {
  badHello: { code: 4400, reason: 'the first message was not an acceptable hello' },
  nameIsAnId: {
    code: 4400,
    reason: 'a worker may not name itself with a device id: its identity is the id its session proved',
  },
  revoked: { code: 4403, reason: 'this worker is no longer registered' },
  helloLate: { code: 4408, reason: 'no hello arrived in time' },
  replaced: { code: 4409, reason: 'this worker linked again; the older link ended' },
  badChannel: { code: 4400, reason: 'the worker channel carried a frame it cannot read' },
  full: { code: 4429, reason: 'this machine holds as many worker links as it allows' },
} as const;

/** How long a worker has to say hello after its stream opens. */
export const HELLO_DEADLINE_MS = 10_000;

/** The most worker links one machine holds at once. A registered worker is the owner's own, so this is a guard, not a quota. */
export const MAX_LIVE_WORKERS = 64;

/** The list is a read of fleet state: the owner, or a governed device that may use the fleet. Never a worker. */
export const USE_FLEET = cap('fleet', 'use');
