/**
 * PULLED ITEMS: `/v1/registry-pulls` (docs/registry.md § Pulled items). Reading the blocked list is open to a ferret. Everything
 * else is a PERSON's: a ferret must not mark an item withdrawn (that parks code) nor lift a block (that lets code run).
 *
 * Reporting a withdrawal narrows (it stops things) and needs only `fleet.use`: the machine checks the publisher's signature
 * itself. Blocking and unblocking are a configure act with the same passkey as installing a code plugin, because lifting a
 * block lets code run again and the two are one decision.
 */
import { ApiError, decodeParameter, jsonResponse, type ApiResponse, type ApiRoute } from '@ferretry/kernel/contract';
import {
  REGISTRY_PULLS_BLOCKED_PATH,
  REGISTRY_PULLS_PATH,
  REGISTRY_PULLS_WITHDRAWN_PATH,
  RegistryBlockRequestSchema,
  RegistryWithdrawalReportSchema,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '../boundary.ts';
import { DaemonIdSchema } from '../boundary.ts';
import { AUDIT, CONFIGURE, GUARD_NONE, SKIP_READ, USE } from '../../../contract/policy.ts';
import { parseBody } from '../body.ts';
import { isAgentCaller } from '../http.ts';
import type { RouteContext } from '../http.ts';
import { refuse } from './registry-installs.ts';
import type { PulledItems } from '../pulls/service.ts';

export type PullsSubsystem = Pick<PulledItems, 'list' | 'report' | 'block' | 'unblock'>;

/** A report is a cheap check of one list; a manifest is at most a few hundred lines. */
const REPORT_MAX_BODY_BYTES = 4 * 1024 * 1024;

function ownerOnly(context: RouteContext, act: string): void {
  if (isAgentCaller(context)) throw new ApiError(403, `a ferret cannot ${act}; the owner does`, 'forbidden');
}

/**
 * The passkey for this act, claimed once. `undefined` means go on. EVERY person needs it, the machine's own shell included,
 * exactly as installing a code plugin does: an unblock can resume code that was approved long ago.
 */
function passkeyRefusal(context: RouteContext): ApiResponse | undefined {
  if (context.claimFreshStepUp?.(STEP_UP_ACTS.registryInstall) === true) return undefined;
  return jsonResponse(
    {
      error: 'blocking or unblocking a publisher needs a passkey confirmation for it, from this device',
      code: STEP_UP_REQUIRED_CODE,
      demand: { ...CONFIGURE.fleet, act: STEP_UP_ACTS.registryInstall },
    } satisfies StepUpRequiredBody,
    403,
  );
}

export function registryPullsRoutes(pulls: PullsSubsystem): readonly ApiRoute[] {
  const answer = async (work: () => Promise<unknown>): Promise<ApiResponse> => jsonResponse(await work().catch(refuse));
  return [
    {
      method: 'GET',
      path: REGISTRY_PULLS_PATH,
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      audit: SKIP_READ,
      guard: GUARD_NONE,
      handle: async () => await answer(() => pulls.list()),
    },
    {
      method: 'POST',
      path: REGISTRY_PULLS_WITHDRAWN_PATH,
      minimum: 'operator',
      caller: 'person',
      capability: USE.fleet,
      noStore: true,
      audit: { record: AUDIT.fleetConfigured },
      guard: GUARD_NONE,
      handle: async context => {
        ownerOnly(context, 'report what a publisher withdrew');
        const body = await parseBody(context.request, RegistryWithdrawalReportSchema, {
          maxBytes: REPORT_MAX_BODY_BYTES,
        });
        return await answer(() => pulls.report(body.signedManifest));
      },
    },
    {
      method: 'POST',
      path: REGISTRY_PULLS_BLOCKED_PATH,
      minimum: 'operator',
      caller: 'person',
      capability: CONFIGURE.fleet,
      noStore: true,
      audit: { record: AUDIT.fleetConfigured },
      guard: GUARD_NONE,
      handle: async context => {
        ownerOnly(context, 'block a publisher');
        const body = await parseBody(context.request, RegistryBlockRequestSchema);
        return passkeyRefusal(context) ?? (await answer(() => pulls.block(body)));
      },
    },
    {
      method: 'DELETE',
      path: `${REGISTRY_PULLS_BLOCKED_PATH}/:publisher`,
      minimum: 'operator',
      caller: 'person',
      capability: CONFIGURE.fleet,
      noStore: true,
      audit: { record: AUDIT.fleetConfigured },
      guard: GUARD_NONE,
      handle: async context => {
        ownerOnly(context, 'unblock a publisher');
        const parsed = DaemonIdSchema.safeParse(decodeParameter(context.params.get('publisher') ?? '') ?? '');
        if (!parsed.success) throw new ApiError(400, 'the publisher in the path is not usable', 'invalid_publisher');
        return passkeyRefusal(context) ?? (await answer(() => pulls.unblock(parsed.data)));
      },
    },
  ];
}
