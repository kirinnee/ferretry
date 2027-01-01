import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import {
  AnsweredSchema,
  AnswerRequestSchema,
  AskAnswerSchema,
  AskRequestSchema,
  CommandsAnswerSchema,
  DoneSchema,
  MineAnswerSchema,
  PageAnswerSchema,
  PageRequestSchema,
  PressAnswerSchema,
  PressRequestSchema,
  ReachesAnswerSchema,
  ReachesRequestSchema,
  ReadAnswerSchema,
  RunAnswerSchema,
  RunRequestSchema,
  RunsAnswerSchema,
  TerminalAnswerSchema,
  TerminalRequestSchema,
  ViewAnswerSchema,
} from './wire.ts';

const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_TEXT_BODY_BYTES });

/** The ferret's own doors: each handler refuses a person, and acts as the ferret the credential names. */
export const FerretEndpoints = endpoints({
  mine: endpoint('GET /v1/worker-access/mine', { response: MineAnswerSchema }),
  ask: endpoint('POST /v1/worker-access/asks', { ...body(AskRequestSchema), response: AskAnswerSchema }),
  runs: endpoint('GET /v1/worker-access/runs', { response: RunsAnswerSchema }),
  run: endpoint('POST /v1/worker-access/runs', { ...body(RunRequestSchema), response: RunAnswerSchema }),
  read: endpoint('GET /v1/worker-access/runs/:run', { response: ReadAnswerSchema }),
  terminal: endpoint('POST /v1/worker-access/terminals', {
    ...body(TerminalRequestSchema),
    response: TerminalAnswerSchema,
  }),
  page: endpoint('POST /v1/worker-access/pages', { ...body(PageRequestSchema), response: PageAnswerSchema }),
  stop: endpoint('POST /v1/worker-access/runs/:run/stop', { response: DoneSchema }),
});

/** The person's doors. */
export const PersonEndpoints = endpoints({
  view: endpoint('GET /v1/worker-access', { response: ViewAnswerSchema }),
  commands: endpoint('GET /v1/worker-access/workers/:worker/commands', { response: CommandsAnswerSchema }),
  askPress: endpoint('POST /v1/worker-access/asks/:ask/press', {
    ...body(PressRequestSchema),
    response: PressAnswerSchema,
  }),
  answer: endpoint('POST /v1/worker-access/asks/:ask/answer', {
    ...body(AnswerRequestSchema),
    response: AnsweredSchema,
  }),
  workerPress: endpoint('POST /v1/worker-access/workers/:worker/press', {
    ...body(PressRequestSchema),
    response: PressAnswerSchema,
  }),
  reaches: endpoint('POST /v1/worker-access/workers/:worker/reaches', {
    ...body(ReachesRequestSchema),
    response: ReachesAnswerSchema,
  }),
  end: endpoint('DELETE /v1/worker-access/grants/:worker/:ferret', { response: DoneSchema }),
});
