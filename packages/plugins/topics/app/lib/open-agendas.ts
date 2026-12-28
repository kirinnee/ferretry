/** One page of a topic's OPEN items (`GET /v1/agendas?state=open`), parsed at the boundary. */
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { AgendaSummaryReadSchema, type TopicCall } from '../../contract/index.ts';

const AGENDAS_OF = 'GET /v1/agendas';

const AgendasPageSchema = z.object({
  agendas: z.array(AgendaSummaryReadSchema),
  next: AskIdSchema.optional(),
});

/** One page of the topic's OPEN items after `before` (the lowest id read so far), newest first; `next` is set while more are open. */
export const readOpenAgendas = async (
  client: TopicCall,
  topic: string,
  before: string,
): Promise<z.infer<typeof AgendasPageSchema>> =>
  AgendasPageSchema.parse(await client.call(AGENDAS_OF, { query: { topic, state: 'open', before, limit: '50' } }));
