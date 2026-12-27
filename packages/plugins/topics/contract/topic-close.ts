/**
 * CLOSING A TOPIC AND OPENING IT AGAIN (the owner's two presses): `POST /v1/topics/:id/close` and `/open`, in Asks' own answers. Pure over a
 * `call`; the daemon decides who may (the owner only) and what a ferret is told, so an answer of `false` is "it was not so", never a failure.
 */
import { z } from 'zod';

const TOPIC_CLOSE = 'POST /v1/topics/:id/close';
const TOPIC_OPEN = 'POST /v1/topics/:id/open';

/** The slice of a machine's client these two writes call through (a write carries its own request id, so a repeat is one write). */
export interface TopicWriteCall {
  readonly call: (
    route: string,
    init: {
      readonly params: Record<string, string>;
      readonly body: unknown;
      readonly headers: Record<string, string>;
    },
  ) => Promise<unknown>;
}

const ClosedSchema = z.object({ closed: z.boolean() });
const OpenedSchema = z.object({ opened: z.boolean() });

/** Closes an open topic. `false`: it was not open (somebody closed it first). A reason may be given, never must. */
export const closeTopic = async (client: TopicWriteCall, id: string, why?: string): Promise<boolean> =>
  ClosedSchema.parse(
    await client.call(TOPIC_CLOSE, {
      params: { id },
      body: why === undefined || why.trim() === '' ? {} : { why: why.trim() },
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    }),
  ).closed;

/** Opens a topic the owner closed, whole. `false`: it was not closed by the owner (open already, or closed by its ferret or by itself). */
export const openTopic = async (client: TopicWriteCall, id: string): Promise<boolean> =>
  OpenedSchema.parse(
    await client.call(TOPIC_OPEN, { params: { id }, body: {}, headers: { 'x-fy-request-id': crypto.randomUUID() } }),
  ).opened;
