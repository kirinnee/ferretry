import { endpoint, endpoints, MAX_REQUEST_BODY_BYTES, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { ToolRunAnswerSchema, ToolRunRequestSchema } from './run.ts';
import {
  ToolActsAnswerSchema,
  ToolActsSetAnswerSchema,
  ToolActsSetRequestSchema,
  ToolActsTakeBackAnswerSchema,
  ToolActsTakeBackRequestSchema,
} from './tool-acts/page.ts';
import { ToolSearchAnswerSchema } from './search.ts';
import {
  ToolApprovalSchema,
  ToolMovedAnswerSchema,
  ToolUndoRequestSchema,
  ToolUpdateRequestSchema,
  ToolUpdatesAnswerSchema,
} from './update.ts';
import {
  ToolAddAnswerSchema,
  ToolAddRequestSchema,
  ToolHeldAnswerSchema,
  ToolListAnswerSchema,
  ToolNeedAnswerSchema,
  ToolNeedRequestSchema,
  ToolNeedsAnswerSchema,
  ToolPackageFilesSchema,
  ToolRemoveAnswerSchema,
  ToolShowAnswerSchema,
  ToolUseAnswerSchema,
  ToolUseRequestSchema,
} from './wire.ts';

const orHeld = <Response extends z.ZodType>(response: Response) => z.union([ToolHeldAnswerSchema, response]);
const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_TEXT_BODY_BYTES });

/** Tools' JSON routes, shared by the daemon, CLI and app. Held writes answer 202 with the held alternative. */
export const ToolsEndpoints = endpoints({
  list: endpoint('GET /v1/tools', { response: ToolListAnswerSchema }),
  search: endpoint('GET /v1/tools/search', { response: ToolSearchAnswerSchema }),
  updates: endpoint('GET /v1/tools/updates', { response: ToolUpdatesAnswerSchema }),
  offer: endpoint('GET /v1/tools/update-offer', { response: ToolApprovalSchema }),
  update: endpoint('POST /v1/tools/update', {
    ...body(ToolUpdateRequestSchema),
    response: orHeld(ToolMovedAnswerSchema),
  }),
  undo: endpoint('POST /v1/tools/undo', { ...body(ToolUndoRequestSchema), response: orHeld(ToolMovedAnswerSchema) }),
  needs: endpoint('GET /v1/tools/needs', { response: ToolNeedsAnswerSchema }),
  package: endpoint('GET /v1/tools/:tool/package', { response: ToolPackageFilesSchema }),
  show: endpoint('GET /v1/tools/:tool', { response: ToolShowAnswerSchema }),
  // A package can carry 200 skill files of 128 KiB each: retain the existing daemon ceiling.
  add: endpoint('POST /v1/tools/installs', {
    request: ToolAddRequestSchema,
    maxBytes: MAX_REQUEST_BODY_BYTES,
    response: orHeld(ToolAddAnswerSchema),
  }),
  // 64 arguments of 8 KiB, plus JSON escaping, can exceed the text ceiling: retain the existing bound.
  run: endpoint('POST /v1/tools/run', {
    request: ToolRunRequestSchema,
    maxBytes: MAX_REQUEST_BODY_BYTES,
    response: ToolRunAnswerSchema,
  }),
  need: endpoint('POST /v1/tools/need', { ...body(ToolNeedRequestSchema), response: ToolNeedAnswerSchema }),
  use: endpoint('POST /v1/tools/use', { ...body(ToolUseRequestSchema), response: orHeld(ToolUseAnswerSchema) }),
  // The rows of a tool with a login and the yes that lasts (point 129): read, set a row, take a yes back.
  acts: endpoint('GET /v1/tools/acts', { response: ToolActsAnswerSchema }),
  setAct: endpoint('POST /v1/tools/acts', {
    ...body(ToolActsSetRequestSchema),
    response: orHeld(ToolActsSetAnswerSchema),
  }),
  takeBack: endpoint('POST /v1/tools/acts/take-back', {
    ...body(ToolActsTakeBackRequestSchema),
    response: ToolActsTakeBackAnswerSchema,
  }),
  remove: endpoint('DELETE /v1/tools/installs/:tool/:install', { response: orHeld(ToolRemoveAnswerSchema) }),
});
