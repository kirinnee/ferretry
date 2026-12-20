/**
 * The TailFeed (CORE-0): how anything reads a ferret's conversation as it grows. It reads a ferret's {@link TailWindow}: on the
 * daemon that is the mirror's, on a Tail host its own. Voice and the conversation plugin build against the port; they never see
 * which side they are on.
 *
 * A subscriber that cannot keep up is not allowed to grow a queue: past {@link FEED_QUEUE} waiting events it is handed a
 * `reset` and the window as it is now, the same thing a subscriber that fell below the kept floor gets. A `reset` always says
 * "drop what you hold and take what follows", so there is never a silent gap.
 */
import type {
  FerretId,
  TailEvent,
  TailFeed,
  TailRecord,
  TailSubscribeOptions,
  TailVersion,
} from '../../contract/index.ts';
import type { TailWindow } from './window.ts';

export const FEED_QUEUE = 1024;

export interface FeedWindows {
  get(ferret: string): TailWindow | undefined;
}

export function createTailFeed(windows: FeedWindows): TailFeed {
  async function* subscribe(
    ferretId: FerretId,
    from: TailVersion | 'end',
    options: TailSubscribeOptions = {},
  ): AsyncGenerator<TailEvent> {
    const window = windows.get(ferretId);
    if (window === undefined) throw new Error('this ferret has no tail here');
    const signal = options.signal;
    if (signal?.aborted === true) return;

    const shaped = (event: TailEvent): TailEvent => {
      if (event.type !== 'record' || event.record.kind !== 'tool-result' || options.toolResultBodies === true)
        return event;
      const { text: _body, ...rest } = event.record;
      return { type: 'record', record: rest satisfies TailRecord };
    };
    const startOver = (): TailEvent[] => [
      { type: 'reset', epoch: window.head()?.epoch ?? 0 },
      ...window.all().map(record => shaped({ type: 'record', record })),
    ];

    let queue: TailEvent[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    const stop = (): void => {
      done = true;
      wake?.();
    };
    const hear = (event: TailEvent): void => {
      // A reset the window made is a new start; what was waiting is of the old one.
      if (event.type === 'reset') queue = [];
      queue.push(shaped(event));
      if (queue.length > FEED_QUEUE) queue = startOver();
      wake?.();
    };

    // Replay and subscription happen with no await between, so no record can fall in the gap.
    if (from !== 'end') {
      const newer = window.after(from, Number.MAX_SAFE_INTEGER);
      queue = newer === 'below' ? startOver() : newer.map(record => shaped({ type: 'record', record }));
    }
    const unsubscribe = window.subscribe(hear);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      while (!done) {
        const next = queue.shift();
        if (next !== undefined) yield next;
        else await new Promise<void>(resolve => (wake = resolve));
      }
    } finally {
      unsubscribe();
      signal?.removeEventListener('abort', stop);
    }
  }
  return { subscribe };
}
