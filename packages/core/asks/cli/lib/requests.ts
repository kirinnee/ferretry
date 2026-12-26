import {
  EndReasonSchema,
  END_REASONS,
  NEVER_EXPIRES,
  type RequestEnded,
  type RequestSummary,
} from '@ferretry/core-asks/contract/v2';
import type { TopicsClient, TopicsIo } from './agenda-doc.ts';

/**
 * `fy request ls` and `fy request end <id> --reason <reason>` (Work wiring E24b): the owner's stack of open Requests, and the end of a
 * Request whose cause has ended (a login was reset, the sign-in happened elsewhere). They speak `GET /v1/requests` and
 * `POST /v1/requests/:id/end`, which hold the rules (who may end one, what an answered one does); this only says what happened.
 */
export class RequestsController {
  constructor(
    private readonly client: TopicsClient,
    private readonly io: TopicsIo,
  ) {}

  /** The open Requests, soonest expiry first: id, when it expires and what then, who waits, and the title. */
  async list(): Promise<void> {
    const stack = (await this.client.call('GET /v1/requests')) as { rows: readonly RequestSummary[] };
    this.io.success(
      stack.rows.length === 0
        ? 'no open requests'
        : stack.rows
            .map(
              row =>
                `${row.id}  ${row.expiresAt === NEVER_EXPIRES ? 'never expires' : `expires ${row.expiresAt}, then ${row.default}`}  [${row.cause}${row.waiting > 0 ? `, ${String(row.waiting)} waiting` : ''}]  ${row.title}`,
            )
            .join('\n'),
    );
  }

  /** Ends a Request with the reason its cause ended. "Already ended" is an answer, not a failure: ending twice is safe. */
  async end(id: string, reason: string | undefined): Promise<void> {
    const parsed = EndReasonSchema.safeParse(reason);
    if (!parsed.success) throw new Error(`say why it ended: --reason ${END_REASONS.join(' | ')}`);
    // One id per call, on every send of it: the daemon applies a request once per id.
    const headers = { 'x-fy-request-id': crypto.randomUUID() };
    const done = (await this.client.call('POST /v1/requests/:id/end', {
      params: { id },
      body: { reason: parsed.data },
      headers,
    })) as RequestEnded;
    this.io.success(done.ended ? `${id} ended (${parsed.data})` : `${id} not ended: ${done.reason}`);
  }
}
