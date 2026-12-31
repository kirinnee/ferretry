/**
 * The ferret read and move behind the move page, by route key through the half's client.
 * Every answer is PARSED with the contract's schema, so a body this page cannot read is
 * a failed read rather than a claim about the ferret.
 *
 * A move kills a pane and relaunches it, and the client retries a POST on transport failure, so the move carries the
 * request id the daemon needs to recognise a retry of the same act (`missing_request_id` otherwise).
 */

import { type FerretSummary, FerretSummarySchema, MoveSessionRequestSchema } from '../../../contract/index.ts';
import type { ReadPress } from '@ferretry/app/ui';
import type { FerretsClient } from '../../lib/client.ts';
import type { MoveTarget } from './move-model.ts';

const FERRET_ROUTE = 'GET /v1/ferrets/:ferretId';
const MOVE_ROUTE = 'POST /v1/ferrets/:ferretId/move';

/** The answer was not the shape the contract says. Carries no daemon text: a raw parse dump says nothing to a person. */
export class UnreadableAnswerError extends Error {
  constructor(readonly route: string) {
    super('the daemon answered with a body this page cannot read');
    this.name = 'UnreadableAnswerError';
  }
}

const parsed = <T>(route: string, result: { success: true; data: T } | { success: false }): T => {
  if (!result.success) throw new UnreadableAnswerError(route);
  return result.data;
};

export const readFerret = async (
  client: FerretsClient,
  ferret: string,
  press: ReadPress = {},
): Promise<FerretSummary> =>
  parsed(
    FERRET_ROUTE,
    FerretSummarySchema.safeParse(await client.call(FERRET_ROUTE, { params: { ferretId: ferret }, ...press })),
  );

const moveBody = (target: MoveTarget): unknown =>
  MoveSessionRequestSchema.parse({
    agent: target.agent,
    ...(target.model === undefined ? {} : { model: target.model }),
    allowContextDowngrade: target.allowContextDowngrade,
    forceInflight: target.forceInflight === true,
  });

/** Moves the ferret onto `target` on its own CLI. Nothing changes when it throws. */
export const moveFerret = async (
  client: FerretsClient,
  ferret: string,
  target: MoveTarget,
  requestId: string,
): Promise<FerretSummary> =>
  parsed(
    MOVE_ROUTE,
    FerretSummarySchema.safeParse(
      await client.call(MOVE_ROUTE, {
        params: { ferretId: ferret },
        body: moveBody(target),
        headers: { 'x-fy-request-id': requestId },
      }),
    ),
  );
