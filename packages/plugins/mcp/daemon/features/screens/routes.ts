import { ApiError, jsonResponse, type CallContext, type PlainApiResponse } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import {
  McpScreensApproveRequestSchema,
  McpScreensReadRequestSchema,
  McpScreensReviewSchema,
  McpScreensStatusRequestSchema,
  McpScreensStatusSchema,
  McpScreensSwitchRequestSchema,
} from '../../../contract/screens.ts';
import { McpInventoryRefusal } from '../../lib/inventory/service.ts';
import type { McpScreens } from './service.ts';

async function body<T>(call: CallContext, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(await call.request.text(32 * 1024));
  } catch {
    throw new ApiError(400, 'The screen request must be a small JSON object.', 'invalid_request');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new ApiError(400, 'The screen request is incomplete. Read the screens again.', 'invalid_request');
  return parsed.data;
}
async function answer(work: () => Promise<unknown>): Promise<PlainApiResponse> {
  try {
    return jsonResponse(await work());
  } catch (error) {
    if (error instanceof McpInventoryRefusal) throw new ApiError(error.status, error.message, error.code);
    throw new ApiError(
      503,
      'This machine could not check screen approval. The text answer stays available.',
      'mcp_screens_unavailable',
    );
  }
}
export function screenRoutes(screens: McpScreens, changed: () => void = () => undefined) {
  return {
    'GET /v1/mcp/screens/status': async (call: CallContext) => {
      const request = McpScreensStatusRequestSchema.safeParse(
        Object.fromEntries(
          [...call.request.query].map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
        ),
      );
      if (!request.success)
        throw new ApiError(400, 'Name a server or a ferret to read its screen switches.', 'invalid_request');
      return await answer(async () =>
        McpScreensStatusSchema.parse(await screens.status(request.data.id, request.data.ferretId)),
      );
    },
    'POST /v1/mcp/screens/switch': async (call: CallContext) => {
      const request = await body(call, McpScreensSwitchRequestSchema);
      return await answer(async () => {
        const result = await screens.switch(request.id, request.on, request.ferretId);
        changed();
        return result;
      });
    },
    'POST /v1/mcp/screens/read': async (call: CallContext) => {
      const request = await body(call, McpScreensReadRequestSchema);
      return await answer(async () => McpScreensReviewSchema.parse(await screens.read(request.id, request.ferretId)));
    },
    'POST /v1/mcp/screens/approve': async (call: CallContext) => {
      const request = await body(call, McpScreensApproveRequestSchema);
      return await answer(async () => {
        const result = await screens.approve(request);
        changed();
        return result;
      });
    },
  };
}
