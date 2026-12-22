/**
 * The routes of `OnboardingEndpoints`: the kernel parses the body and decodes the path, a handler calls the service. A route
 * returns step titles, ids and states, never a credential.
 */
import { ApiError, KERNEL_REFUSALS, textResponse } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import {
  type HostToolsView,
  type McpScanView,
  ONBOARDING_CODES,
  OnboardingEndpoints,
  type OnboardingApi,
} from '../../contract/index.ts';
import { ProgressDamaged } from '../lib/service.ts';

/** A damaged `progress.json` is answered as the kernel answers any damaged store (§9.3), never as an empty run. */
const restate = (error: unknown): unknown =>
  error instanceof ProgressDamaged
    ? new ApiError(KERNEL_REFUSALS.storeDamaged.status, error.sentence, KERNEL_REFUSALS.storeDamaged.code)
    : error;

export function onboardingRoutes(
  api: OnboardingApi,
  hostTools: () => Promise<HostToolsView>,
  mcpScan: () => Promise<McpScanView>,
) {
  return serveEndpoints(
    OnboardingEndpoints,
    {
      view: async () => await api.view(),
      // Nothing is started to find out; names and one-line fixes only.
      hostTools: async () => await hostTools(),
      mcpScan: async () => await mcpScan(),
      answer: async ({ params, body }) => {
        const recorded = await api.answer(params.plugin, params.stepId, body);
        if (recorded === undefined)
          throw new ApiError(
            404,
            `There is no first-run step ${params.plugin}:${params.stepId}.`,
            ONBOARDING_CODES.unknownStep,
          );
        return recorded;
      },
      reset: async () => {
        await api.reset();
        return rawAnswer(textResponse('', 204));
      },
    },
    restate,
  );
}
