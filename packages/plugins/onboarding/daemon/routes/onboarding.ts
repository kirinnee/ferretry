/**
 * The routes of `OnboardingEndpoints`: the kernel parses the body and decodes the path, a handler calls the service. A route
 * returns step titles, ids and states, never a credential.
 */
import {
  type AuthenticatedCredential,
  CAPABILITIES,
  isFerretCall,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse, KERNEL_REFUSALS, type RouteHandler, textResponse } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import {
  type HostToolsView,
  type InstallJob,
  type McpScanView,
  ONBOARDING_CODES,
  OnboardingEndpoints,
  type OnboardingApi,
  type ToolId,
  type ToolWay,
  type ToolsView,
} from '../../contract/index.ts';
import { ProgressDamaged } from '../lib/service.ts';
import { withoutSignedIn } from '../lib/harnesses.ts';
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
  install(
    tools: readonly ToolId[],
    by: ToolsActor,
    password?: string,
    way?: ToolWay,
    step?: 'nix',
  ): Promise<InstallJob>;
}

/** Who the security log names for this caller, from the credential admission derived (the mapping Gate's own records use). */
const actorOf = (call: { readonly credential?: AuthenticatedCredential }): ToolsActor => {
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

/** The route that installs: its key in the served table. */
const INSTALL_ROUTE = 'POST /v1/onboarding/tools/install' as const;

/**
 * THE DOOR OF AN INSTALL, the same as installing from a catalog (registry-installs.ts `claimPasskey`): a ferret never; a governed
 * device holds a FRESH passkey for this one act (claimed once, atomically: the same proof a second time is refused); the host's own
 * admin token over loopback needs none. It runs FIRST, before the body is parsed and before anything on the machine is looked at, so a
 * refused press costs nothing and starts nothing. The act is the registry's `registryInstall`: the sheet names it for the person.
 */
export const freshPasskeyFirst =
  (handle: RouteHandler): RouteHandler =>
  async call => {
    if (isFerretCall(call)) throw new ApiError(403, 'a ferret cannot install tools; the owner does', 'forbidden');
    if (call.governance?.governed !== true || call.claimFreshStepUp?.(STEP_UP_ACTS.registryInstall) === true)
      return await handle(call);
    return jsonResponse(
      {
        error: 'installing tools on this computer needs a passkey confirmation for it, from this device',
        code: STEP_UP_REQUIRED_CODE,
        demand: { capability: CAPABILITIES.fleet, axis: 'configure', act: STEP_UP_ACTS.registryInstall },
      } satisfies StepUpRequiredBody,
      403,
    );
  };

export function onboardingRoutes(
  api: OnboardingApi,
  hostTools: () => Promise<HostToolsView>,
  mcpScan: () => Promise<McpScanView>,
  tools: ToolsRoutes,
) {
  const served = serveEndpoints(
    OnboardingEndpoints,
    {
      view: async ({ call }) => {
        const view = await api.view();
        // The sign-in look is for a person's page: a ferret that asks is told the rest, never whether a tool is signed in.
        return isFerretCall(call) && view.harnesses !== undefined
          ? { ...view, harnesses: [...withoutSignedIn(view.harnesses)] }
          : view;
      },
      // Nothing is started to find out; names and one-line fixes only.
      hostTools: async () => await hostTools(),
      // The same reading plus the job (running, or the last that finished). Nothing is started to find out.
      tools: async () => {
        const view = await tools.read();
        const job = tools.current();
        return job === undefined ? view : { ...view, job };
      },
      toolsInstall: async ({ body, call }) =>
        await tools.install(body.tools, actorOf(call), body.password, body.way, body.step),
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
  return { ...served, [INSTALL_ROUTE]: freshPasskeyFirst(served[INSTALL_ROUTE]) };
}
