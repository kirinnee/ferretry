import { SessionCommandError } from '../session/errors.ts';
import type { IStreamIo } from '../stream/ports.ts';
import { renderEvent } from '../stream/render.ts';
import { EVENT_PAGE, type IEventPages } from './ports.ts';

/** Flags accepted by `fy events`. */
export interface EventsOptions {
  readonly after?: number;
  readonly limit?: number;
  readonly json?: boolean;
}

/** A caller-supplied number that must be a whole one, at least `minimum`. */
function whole(value: number | undefined, flag: string, minimum: 0 | 1): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new SessionCommandError(`${flag} must be a ${minimum === 0 ? 'non-negative' : 'positive'} integer`);
  return value;
}

/**
 * `fy events <id>`: the journal events recorded for one ferret, after `--after`, at most `--limit`, one line each
 * (`--json`: one protocol event per line).
 *
 * It reads the durable history through the daemon's paged events read (`GET /v1/ferrets/:ferretId/events`, the one
 * `fy wait` uses): an exact per-ferret cursor, a page of at most {@link EVENT_PAGE}, every event masked. It asks for
 * the next page until `--limit` is met or a page comes back short or empty, so a long history is read whole, never
 * refused. Following the journal live, and the stream's own bounded catch-up, belong to `fy stream`.
 */
export class EventsController {
  constructor(
    private readonly events: IEventPages,
    private readonly out: Pick<IStreamIo, 'success'>,
  ) {}

  async read(reference: string, options: EventsOptions): Promise<void> {
    let previous = whole(options.after, '--after', 0) ?? 0;
    const limit = whole(options.limit, '--limit', 1);
    let remaining = limit ?? Number.POSITIVE_INFINITY;
    for (;;) {
      const asked = Math.min(EVENT_PAGE, remaining);
      const page = await this.events.eventsPage(reference, previous, asked);
      for (const event of page) {
        if (event.sequence <= previous)
          throw new Error(
            `the daemon returned a non-advancing event sequence #${event.sequence} for ${event.sessionId} after #${previous}`,
          );
        previous = event.sequence;
        this.out.success(options.json === true ? JSON.stringify(event) : renderEvent(event));
      }
      remaining -= page.length;
      if (remaining <= 0 || page.length < asked) return;
    }
  }
}
