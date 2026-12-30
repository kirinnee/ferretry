/**
 * The routes a machine's setup is read and changed through (docs/design/account-model.md §4.3, §4.7,
 * §7). The service is `fleet/setup-service.ts`; the import and the clone themselves are reviewed
 * changes staged at `/v1/fleet/proposals`, which run its executors.
 *
 * ## All three are `fleet.configure`
 *
 * The scan reads the person's own harness setup — file names, server names, secret-looking key names —
 * and the export is everything a Clone copies, so neither is a `fleet.use` read even though both write
 * nothing. Installing a tool runs a package manager on this machine, which is a `fleet.configure` act
 * a caller off this host makes only behind the passkey step-up. No answer carries
 * a credential or a secret value.
 *
 * ## `noStore` on all three
 *
 * Every answer is a statement about now: what is installed, and what the host's setup says.
 */
import {
  ApiError,
  type ApiResponse,
  jsonResponse,
  type Log,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { mayReadEmail } from '@ferretry/plugin-logins/contract';
import type { z } from 'zod';
import {
  CloneBundleSchema,
  CloneForgetRequestSchema,
  CloneForgetResultSchema,
  CloneKeysRecordRequestSchema,
  CloneKeysRecordResultSchema,
  CloneReviewRequestSchema,
  CloneReviewSchema,
  SetupScanSchema,
  ToolInstallProgressSchema,
  ToolInstallRequestSchema,
  ToolInstallResultSchema,
} from '../../contract/index.ts';
import { isSignInSecretName, SIGN_IN_NOT_COPIED } from '../lib/service/foreign.ts';
import { FleetSetupRefusal, type FleetSetupService } from '../lib/service/setup-service.ts';
import { parseBody } from './body.ts';
import { UNAVAILABLE } from '../lib/service/assembly.ts';
import { CONFIG_WRITE_UNAVAILABLE } from '../lib/service/ports.ts';

/**
 * WHO IS TOLD A LOGIN'S EMAIL (dominik, 2026-12-26; Logins' `mayReadEmail`): the scan and the export may be asked by a ferret, so the
 * email is left out of what they answer unless the caller is the owner at the computer or a device holding `fleet.configure`.
 * The copy itself matches logins by label then, as it does for a login whose harness recorded no email.
 */
const scanAtTheDoor = (call: Parameters<typeof mayReadEmail>[0], scan: z.infer<typeof SetupScanSchema>) =>
  mayReadEmail(call)
    ? scan
    : {
        ...scan,
        harnesses: scan.harnesses.map(({ account: { email: _email, ...account }, runsOn, ...rest }) => {
          if (runsOn === undefined) return { ...rest, account };
          // A profile's name, or the host of a gateway of one's own, can be a person's or a customer's, like an email; that it runs on
          // Bedrock is not.
          const { detail: _detail, ...where } = runsOn;
          return {
            ...rest,
            account,
            runsOn: where.preset === undefined ? { ...where, name: 'your own gateway' } : where,
          };
        }),
      };
/** The scan as a page of an older version reads it: such a page refuses a whole answer for one field it does not know. */
const withoutRunsOn = (scan: z.infer<typeof SetupScanSchema>): z.infer<typeof SetupScanSchema> => ({
  ...scan,
  harnesses: scan.harnesses.map(({ runsOn: _runsOn, ...rest }) => rest),
});
const bundleAtTheDoor = (call: Parameters<typeof mayReadEmail>[0], bundle: z.infer<typeof CloneBundleSchema>) =>
  mayReadEmail(call)
    ? bundle
    : { ...bundle, credentials: bundle.credentials.map(({ email: _email, ...credential }) => credential) };

/** First-run scan, tool install, the clone export and the clone review. */
export type FleetSetupSubsystem = Pick<
  FleetSetupService,
  | 'scan'
  | 'installTools'
  | 'exclusively'
  | 'exportBundle'
  | 'reviewClone'
  | 'forgetCloneSource'
  | 'recordCloneKeys'
  | 'executors'
>;

/** `403` for a caller the grants refuse; `409` for every other refusal, as the fleet's own answer. */
function refusal(error: FleetSetupRefusal): ApiError {
  if (error.message === UNAVAILABLE || error.message === CONFIG_WRITE_UNAVAILABLE)
    return new ApiError(503, error.message, 'plugin_unavailable');
  return new ApiError(error.code === 'fleet_setup_unauthorized' ? 403 : 409, error.message, error.code);
}

async function answer<Schema extends z.ZodType>(schema: Schema, work: () => Promise<unknown>): Promise<ApiResponse> {
  try {
    return jsonResponse(schema.parse(await work()));
  } catch (error) {
    if (error instanceof FleetSetupRefusal) throw refusal(error);
    throw error;
  }
}

/** The sentence with the person's home folder written as `~`: a log line names no home. */
const withoutHome = (sentence: string, home: string): string =>
  home.length > 1 ? sentence.split(home).join('~') : sentence;

/**
 * This subsystem's handlers, keyed by the manifest's route keys. Who may call, and what the audit log records, are
 * the manifest's descriptors now; a handler only does the work.
 */
export function fleetSetupRoutes(
  subsystem: FleetSetupSubsystem,
  installProgress: () => z.infer<typeof ToolInstallProgressSchema> = () => ({ running: false, items: [] }),
  /** A tool may have come: no file moved, yet a login saved before it has a runtime now. Never rejects. */
  publishMissing: () => Promise<void> = async () => {},
  /** The same for one who does not wait. */
  publishMissingSoon: () => void = () => {},
  /** The daemon's log: an install that failed says so there (the audit log only says that somebody asked). */
  log?: Pick<Log, 'warn'>,
  /** The owner's home folder (the kernel's `paths.home()`): written as `~` in what the log says. */
  home: () => string = () => '',
) {
  return {
    // `?fresh=1` is an explicit "Check again": the tools are looked up now, not answered from the last ten seconds.
    // `?runsOn=1` is a caller that knows the field that says where a tool already runs.
    'GET /v1/runtimes/setup/scan': async call => {
      const fresh = queryValue(call.request, 'fresh') === '1';
      const known = queryValue(call.request, 'runsOn') === '1';
      const scanned = await answer(SetupScanSchema, async () => {
        const scan = await subsystem.scan({ fresh });
        return scanAtTheDoor(call, known ? scan : withoutRunsOn(scan));
      });
      if (fresh) publishMissingSoon();
      return scanned;
    },
    'POST /v1/runtimes/machine/tools/install': async call => {
      const request = await parseBody(call.request, ToolInstallRequestSchema);
      const installed = await answer(ToolInstallResultSchema, async () => {
        const result = await subsystem.installTools(request, call.governance);
        // One warning per tool that did not install: its key, how it ended and the daemon's own sentence, nothing else (no home path, no environment).
        for (const outcome of result.outcomes)
          if (outcome.outcome === 'failed')
            log?.warn('runtimes: a tool did not install', {
              tool: outcome.harness,
              cause: outcome.cause,
              reason: withoutHome(outcome.reason, home()),
            });
        return result;
      });
      // Before the answer: whoever installed starts the first ferret next.
      await publishMissing();
      return installed;
    },
    // What the install now running is doing, read while it runs: the install route answers only when it has finished.
    'GET /v1/runtimes/machine/tools/install/progress': async () =>
      await answer(ToolInstallProgressSchema, async () => installProgress()),
    'GET /v1/runtimes/export': async call =>
      await answer(CloneBundleSchema, async () => bundleAtTheDoor(call, await subsystem.exportBundle())),
    // A review reads this machine's own setup against a bundle and writes nothing; `person` because what it answers is
    // the diff of a configuration the caller is about to change.
    'POST /v1/runtimes/clone/review': async call => {
      const request = await parseBody(call.request, CloneReviewRequestSchema);
      return await answer(CloneReviewSchema, () => subsystem.reviewClone(request, call.governance));
    },
    // Forgetting writes the "last copied" record and nothing else: no copied item, no login, no secret.
    'POST /v1/runtimes/clone/forget': async call => {
      const request = await parseBody(call.request, CloneForgetRequestSchema);
      return await answer(CloneForgetResultSchema, async () => ({
        forgotten: await subsystem.forgetCloneSource(request.source),
      }));
    },
    // The sealed copy of the keys has landed here; this remembers when each side last changed them. It writes only
    // `keys` of the record (timestamps).
    'POST /v1/runtimes/clone/keys': async call => {
      const request = await parseBody(call.request, CloneKeysRecordRequestSchema);
      // Vault's rule, applied here because the contract holds only the name's grammar: a sign-in's own secret is never copied.
      const signIn = request.keys.findIndex(key => isSignInSecretName(key.name));
      if (signIn >= 0) {
        throw new ApiError(
          400,
          `the request body is invalid — keys.${String(signIn)}.name: ${SIGN_IN_NOT_COPIED}`,
          'invalid_request',
        );
      }
      return await answer(CloneKeysRecordResultSchema, () => subsystem.recordCloneKeys(request));
    },
  } satisfies Record<string, RouteHandler>;
}
