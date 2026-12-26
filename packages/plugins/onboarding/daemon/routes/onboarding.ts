/**
 * The routes of `OnboardingEndpoints`: the kernel parses the body and decodes the path, a handler calls the service. A route
 * returns step titles, ids and states, never a credential.
 */
import type { AuthenticatedCredential } from '@ferretry/core-gate/contract';
import { ApiError, KERNEL_REFUSALS, textResponse } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import {
  type HostToolsView,
  type InstallJob,
  type McpScanView,
  ONBOARDING_CODES,
  OnboardingEndpoints,
  type OnboardingApi,
  type ToolId,
  type ToolsView,
} from '../../contract/index.ts';
import { ProgressDamaged } from '../lib/service.ts';
import { ToolsRefused, type ToolsActor } from '../lib/tools-install.ts';

/** A damaged `progress.json` is answered as the kernel answers any damaged store (§9.3), never as an empty run. */
const restate = (error: unknown): unknown =>
  error instanceof ProgressDamaged
    ? new ApiError(KERNEL_REFUSALS.storeDamaged.status, error.sentence, KERNEL_REFUSALS.storeDamaged.code)
    : error instanceof ToolsRefused
      ? new ApiError(409, error.message, ONBOARDING_CODES.toolsRefused)
      : error;

/** What the tools routes need of the daemon half: the reading, the one job and the press. */
export interface ToolsRoutes {
  read(): Promise<ToolsView>;
  current(): InstallJob | undefined;
  install(tools: readonly ToolId[], by: ToolsActor): Promise<InstallJob>;
}

/** Who the security log names for this caller, from the credential admission derived (the mapping Gate's own records use). */
export const actorOf = (call: { readonly credential?: AuthenticatedCredential }): ToolsActor => {
  const credential = call.credential;
  if (credential === undefined) return { kind: 'anonymous' };
  switch (credential.tokenClass) {
    case 'device':
      return { kind: 'device', deviceId: credential.principal.holder };
    case 'warden':
      return { kind: 'warden' };
    case 'connector':
      return { kind: 'connector' };
    default:
      return { kind: 'host' };
  }
};

export function onboardingRoutes(
  api: OnboardingApi,
  hostTools: () => Promise<HostToolsView>,
  mcpScan: () => Promise<McpScanView>,
  tools: ToolsRoutes,
) {
  return serveEndpoints(
    OnboardingEndpoints,
    {
      view: async () => await api.view(),
      // Nothing is started to find out; names and one-line fixes only.
      hostTools: async () => await hostTools(),
      // The same reading plus the job (running, or the last that finished). Nothing is started to find out.
      tools: async () => {
        const view = await tools.read();
        const job = tools.current();
        return job === undefined ? view : { ...view, job };
      },
      toolsInstall: async ({ body, call }) => await tools.install(body.tools, actorOf(call)),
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
