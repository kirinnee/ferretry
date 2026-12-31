import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_STUCK_WORK } from '../../contract/stuck-work.ts';
import type { StuckMemory } from '../lib/stuck-work.ts';

/**
 * How the last look, the times without one and the turns of the leads stand in the file: as things of their own, which an older build reads as things that are not
 * stuck any more and drops. A field of its own would make the whole file unreadable for it.
 */
const LAST_LOOK = 'look:last';
const ASLEEP = 'asleep:';
/** The end of the first turn of the lead that was told of a thing, beside that thing. */
const TURNED = 'turned:';

/** `state/warden/stuck-work.json` over the kernel's state folder: what the way up has seen and done, written before it tells anybody. */
export class StateStuckWork {
  constructor(private readonly state: StatePort) {}

  /** The memory as last written; `undefined` when there is none yet or the file is damaged (counting starts again). */
  async read(): Promise<StuckMemory | undefined> {
    const read = await this.state.read(WARDEN_STUCK_WORK);
    if (!read.ok || read.value === undefined) return undefined;
    const { [LAST_LOOK]: last, ...rest } = read.value.things;
    const own = Object.entries(rest);
    return {
      firstLook: read.value.firstLook,
      things: Object.fromEntries(
        own.flatMap(([key, seen]) => {
          if (key.startsWith(ASLEEP) || key.startsWith(TURNED)) return [];
          const turned = rest[`${TURNED}${key}`]?.since;
          return [[key, { ...seen, ...(turned === undefined ? {} : { turned }) }]];
        }),
      ),
      ...(last === undefined ? {} : { lastLook: last.since }),
      asleep: own.flatMap(([key, { since, listed }]) =>
        key.startsWith(ASLEEP) && listed !== undefined ? [{ from: since, to: listed }] : [],
      ),
    };
  }

  async write(memory: StuckMemory): Promise<void> {
    const written = await this.state.update(WARDEN_STUCK_WORK, () => ({
      format: 1 as const,
      firstLook: memory.firstLook,
      things: {
        ...Object.fromEntries(
          Object.entries(memory.things).flatMap(([key, { turned, ...seen }]) => [
            [key, seen],
            ...(turned === undefined ? [] : [[`${TURNED}${key}`, { since: turned }]]),
          ]),
        ),
        ...(memory.lastLook === undefined ? {} : { [LAST_LOOK]: { since: memory.lastLook } }),
        ...Object.fromEntries(
          (memory.asleep ?? []).map(gap => [`${ASLEEP}${gap.from}`, { since: gap.from, listed: gap.to }]),
        ),
      },
    }));
    if (!written.ok) throw new Error(written.error.sentence);
  }
}
