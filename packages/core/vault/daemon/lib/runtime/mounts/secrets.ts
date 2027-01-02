import { TERMINAL_QUERY } from '@ferretry/core-ferrets/contract';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  jsonResponse,
  queryValue,
} from '@ferretry/kernel/contract';
import {
  claimEveryCallerProof,
  ferretOf,
  isFerretCall,
  openLooseningAct,
  ownerValueDevice,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '@ferretry/core-gate/contract';
import {
  everyTerminalLimitedSentence,
  everyTerminalNameProblem,
  type EveryTerminalAnswer,
  keyOfRow,
  MACHINE_TARGET,
  parseScopedKey,
  scopedKey,
  type SecretName,
  SecretNameSchema,
  type SecretScope,
  type SecretSummary,
  SecretUseRequestSchema,
} from '../../../../contract/index.ts';
import {
  cloneImportSubject,
  cloneImportWords,
  copyAccountsSubject,
  copyAccountsWords,
} from '../../secrets/copy-accounts-subject.ts';
import type { SecretCaller } from '../../secrets/resolve.ts';
import { parseBody } from '../../api/body.ts';
import { SecretCloneError, type SecretExportService, type SecretImportService } from '../../secrets/clone.ts';
import type { EveryTerminalMarks } from '../../secrets/every-terminal.ts';
import type { SecretLimitsAdmin, SecretLimitsSource } from '../../secrets/limits.ts';
import { SecretStoreError, type SecretReferenceSource, UnknownSecretError } from '../../secrets/types.ts';
import { SecretUseError, type SecretUseService } from '../../secrets/use.ts';
import type { SecretDirectory } from '../../secrets/vault.ts';
import { secretListView } from '../../secrets/view.ts';
import {
  PutSecretBodySchema,
  PutSecretLimitsBodySchema,
  SecretLimitsResultSchema,
  type SecretCloneRefusal,
  SecretExportRequestSchema,
  SecretExportResponseSchema,
  SecretImportCompleteRequestSchema,
  type SecretImportId,
  SecretImportIdSchema,
  SecretImportOfferSchema,
  SecretImportOpenRequestSchema,
  SecretImportResultSchema,
} from '../../../../contract/index.ts';

/**
 * The secret store's HTTP surface (today's `lib/runtime/mounts/secrets.ts`, the vault half: `/v1/secrets*`). The
 * saved-login, account and 2FA routes that shared today's file are Accounts' and Logins' ports.
 *
 * READ THE ROUTE LIST AND NOTICE WHAT IS ABSENT. There is no `GET /v1/secrets/:name`, and there never will be: **no
 * route returns a secret value** (S6). Not to a browser, not to the CLI, not to an agent, not to a debug endpoint.
 * It is enforced by the type this surface is handed — `SecretDirectory` has no method that opens ciphertext, so a
 * value cannot be projected here even by accident. Adding a getter "just for testing" would delete the feature.
 *
 * `POST /v1/secrets/use` is how a value is used instead (S5). The daemon spawns a child with the secret in THAT
 * child's environment, and answers with the child's output, masked. An agent writes the name; the value never
 * enters the agent's own conversation.
 *
 * WHAT THAT DOES AND DOES NOT PROMISE — say it wherever this is described, including on screen:
 * - Protects against: secrets landing in transcripts and shell history, a person reading one off a screen, a value
 *   written into configuration or copied along with it, a tool printing one by accident.
 * - Does NOT protect against: an agent that is actively trying to exfiltrate a secret it may use. It can transform
 *   the value — `echo $KEY | base64` — and masking cannot recognise what it cannot match. The boundary is `sudo`'s.
 *
 * A FERRET HOLDS THE ADMIN TOKEN BUT MAY NOT WRITE THE STORE: set, replace, delete, and filing or sealing a copy are
 * refused to an agent (`ownerOnly`). It lists names and uses a secret by name (S31).
 *
 * The descriptors (minimum, caller, capability, noStore, audit, guard) are the manifest's; this file holds handlers.
 */

/** A damaged store is a 500: the caller did nothing wrong. */
const STORE_STATUS: Readonly<Record<SecretStoreError['failure'], number>> = {
  unreadable: 500,
  key_missing: 500,
  undecipherable: 500,
  full: 409,
};

const USE_STATUS: Readonly<Record<SecretUseError['refusal'], number>> = {
  invalid_cwd: 400,
  unknown_secret: 404,
  // Nothing ran: a declared mask provider is down, so output could not be masked. Retrying later is safe.
  masks_unavailable: 503,
  // A secret's own limit (or an unreadable limits file) refused the program: nothing ran, and the owner changes the limit.
  secret_limited: 403,
};

/** How each clone refusal answers. An unreadable identity is this daemon's fault, so it is a 503. */
const CLONE_STATUS: Readonly<Record<SecretCloneRefusal, number>> = {
  identity_unavailable: 503,
  offer_invalid: 400,
  offer_expired: 410,
  same_machine: 400,
  import_unknown: 404,
  import_spent: 409,
  bundle_invalid: 400,
  accounts_unavailable: 409,
  accounts_refused: 400,
  unknown_account: 404,
  copy_incomplete: 500,
};

/** Re-raises a domain failure as its HTTP answer, and anything else as itself so a genuine bug is still a 500. */
function reraise(error: unknown): never {
  if (error instanceof UnknownSecretError)
    throw new ApiError(404, `this daemon holds no secret named ${error.names.join(', ')}`, 'unknown_secret');
  if (error instanceof SecretCloneError)
    throw new ApiError(
      CLONE_STATUS[error.refusal],
      error.message,
      error.refusal,
      undefined,
      error.facts === undefined ? undefined : { incomplete: error.facts },
    );
  if (error instanceof SecretUseError) throw new ApiError(USE_STATUS[error.refusal], error.message, error.refusal);
  if (error instanceof SecretStoreError) throw new ApiError(STORE_STATUS[error.failure], error.message, error.failure);
  throw error;
}

/**
 * THE SECRET STORE IS THE OWNER'S TO WRITE. Every ferret holds an admin credential, so without this a confused or
 * prompt-injected agent could replace `GITHUB_TOKEN` with a value it controls, or delete it. Refused here, before a
 * body is read, with the two ways a ferret does reach the store (S32): an input request, or a sealed copy. Both put a
 * card in front of the owner.
 */
function ownerOnly(call: CallContext, act: string): void {
  if (!isFerretCall(call)) return;
  throw new ApiError(
    403,
    `a ferret cannot ${act}; the owner does. To get a value into the store, ask the owner with an input request (they see an input and type the value), or paste a sealed copy into the store (secure copy). Both show the owner an input.`,
    'forbidden',
  );
}

/**
 * The key in the path, decoded and validated as one this store could ever have held: a machine name, or a scoped key
 * (`project:<id>:NAME`, `ferret:<id>:NAME`) naming the project's or the ferret's secret.
 */
function pathSecretKey(call: CallContext): SecretName {
  const decoded = decodeParameter(call.params.get('name') ?? '') ?? '';
  const parsed = parseScopedKey(decoded);
  if (parsed === undefined || !SecretNameSchema.safeParse(parsed.name).success)
    throw new ApiError(400, 'the secret name in the path is not usable', 'invalid_secret_name');
  return decoded;
}

/** A MACHINE secret's plain name in the path ("In every terminal" marks machine secrets only; a scoped key is refused). */
function pathSecretName(call: CallContext): SecretName {
  const decoded = decodeParameter(call.params.get('name') ?? '');
  const parsed = SecretNameSchema.safeParse(decoded ?? '');
  if (!parsed.success) throw new ApiError(400, 'the secret name in the path is not usable', 'invalid_secret_name');
  return parsed.data;
}

/** The import id in the path, validated as one this daemon could ever have minted. */
function pathImportId(call: CallContext): SecretImportId {
  const parsed = SecretImportIdSchema.safeParse(decodeParameter(call.params.get('importId') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(404, 'no such secret import', 'import_unknown');
  return parsed.data;
}

/** Everything these routes need, already built. */
export interface SecretSubsystem {
  /** Management only. It cannot open a secret, which is why a route may hold one. */
  readonly directory: SecretDirectory;
  /** Where configuration names secrets, so an unresolvable reference is visible before it fails (S65). */
  readonly references: SecretReferenceSource;
  /** Use-without-read. Holds the vault; returns only a child's masked output. */
  readonly uses: SecretUseService;
  /** The TARGET's half of copying secrets between machines. Write-only, like `directory`. */
  readonly imports: SecretImportService;
  /** The SOURCE's half: holds the vault, answers only ciphertext sealed to another machine. */
  readonly exports: SecretExportService;
  /** Which secrets are marked "In every terminal": names only, in their own file. */
  readonly everyTerminal: EveryTerminalMarks;
  /** Each secret's own host and program limits: read for the listing, written only through the config service. */
  readonly limits: SecretLimitsSource & SecretLimitsAdmin;
  /** Called after a change to the set of names (the `vault.secrets-changed` wake-up). */
  readonly changed: () => void;
  /** Who a ferret is for a lookup: itself and the project Ferrets stamped on it. Nobody else's word counts. */
  readonly callerFor: (ferret: string | undefined) => Promise<SecretCaller>;
  /** The project a ferret was started in, for the listing's "hides" notes. */
  readonly projectOf: (ferret: string) => Promise<string | undefined>;
  /** Records a name that applied from a scope narrower than the machine, by name and scope (never a value). */
  readonly scopeNoted: (
    action: string,
    event: 'secrets.used' | 'secrets.changed',
    ferret?: string,
  ) => (name: string, scope: SecretScope) => void;
}

/**
 * Sealing secrets for another machine (S159). THE VALUES LEAVE THIS DAEMON, so a governed caller proves a passkey
 * for THIS ACT, every time — even an unlocked device, exactly like adding a device (owner decision 2026-10-20). The
 * owner at the machine is asked for nothing. The governance is the boundary's, never re-derived here; its absence
 * refuses.
 */
async function exportSecrets(exports: SecretExportService, call: CallContext): Promise<ApiResponse> {
  ownerOnly(call, 'seal secrets for another machine');
  if (call.governance === undefined)
    throw new ApiError(500, 'this daemon cannot say who is asking, so it is refusing', 'internal_error');
  const importId = pathImportId(call);
  const request = await parseBody(call.request, SecretExportRequestSchema);
  // A COPY THAT CARRIES ACCOUNTS HANDS THE TARGET EVERY ACCOUNT VALUE, so it is the owner's value-returning act and not "copy
  // secrets" (docs/grants.md, `copy-accounts`). The "target" is whoever signed the offer and any identity can mint one: no
  // check here can tell the owner's machine from a made-up one, so the PASSKEY IS THE PROOF — bound to the machine's whole
  // daemon id (read from the one offer that verified), the key, the names, the accounts and the seeds. Only a governed paired
  // device holding BOTH secrets.configure and fleet.configure may ask; the admin token and every ferret are refused, and no
  // build skips the passkey.
  if (request.accounts !== undefined) {
    ownerValueDevice(call, 'secrets');
    ownerValueDevice(call, 'fleet');
    try {
      const verified = await exports.verifiedTarget(importId, request);
      const copy = {
        importId,
        targetDaemonId: verified.daemonId,
        publicKey: verified.publicKey,
        names: request.names,
        accounts: request.accounts.ids,
        seeds: request.accounts.seeds,
      };
      const subject = copyAccountsSubject(copy);
      // CLAIMED before anything is sealed: of two requests on one proof exactly one seals, and a seal that then fails has used it up.
      if (call.claimFreshStepUp?.(STEP_UP_ACTS.copyAccounts, subject) !== true)
        return jsonResponse(
          {
            error:
              'copying these accounts to that machine needs a passkey confirmation for exactly this copy, from this device',
            code: STEP_UP_REQUIRED_CODE,
            demand: {
              capability: 'secrets',
              axis: 'configure',
              act: 'copy-accounts',
              subject,
              summary: copyAccountsWords(copy),
            },
          } satisfies StepUpRequiredBody,
          403,
          { 'Cache-Control': 'no-store' },
        );
      return jsonResponse(SecretExportResponseSchema.parse(await exports.seal(importId, request)));
    } catch (error) {
      return reraise(error);
    }
  }
  // ONE PROOF, ONE ACT: a governed caller's proof is CLAIMED here, before anything is sealed, never read off the
  // admission snapshot and spent after — of two requests admitted on one proof exactly one seals. No restore: a seal
  // that then fails has used the proof up, and the person confirms again. The owner at the machine claims nothing.
  if (call.governance.governed && call.claimFreshStepUp?.(STEP_UP_ACTS.cloneSecrets) !== true)
    return jsonResponse(
      {
        error: 'copying secrets to another machine needs a passkey confirmation for it, from this device',
        code: STEP_UP_REQUIRED_CODE,
        demand: { capability: 'secrets', axis: 'configure', act: 'clone-secrets' },
      } satisfies StepUpRequiredBody,
      403,
    );
  try {
    return jsonResponse(SecretExportResponseSchema.parse(await exports.seal(importId, request)));
  } catch (error) {
    return reraise(error);
  }
}

/**
 * The handlers by route key. `noStore` on every route (the manifest's): a secret listing is live state an operator
 * acts on, and a use response is a command's output. GOVERNED BY `secrets` (S38): the list and the use sit on `use`,
 * set, delete and the three copy routes on `configure`.
 */
export function secretRouteHandlers(subsystem: SecretSubsystem) {
  const {
    directory,
    references,
    uses,
    imports,
    exports,
    everyTerminal,
    limits,
    changed,
    callerFor,
    projectOf,
    scopeNoted,
  } = subsystem;
  return {
    // Deliberately NOT wrapped in `reraise`: a damaged store is part of this answer (S141), reported as
    // `health: 'damaged'` with a diagnosis. A person shown an empty list would recreate every secret on top of it.
    // A ferret is listed only what it can reach (its own project's and ferret's scopes and the machine's); the owner sees all.
    // The "In every terminal" marks are machine names: only a machine row carries one.
    'GET /v1/secrets': async (call?: CallContext): Promise<ApiResponse> =>
      jsonResponse(
        await secretListView(
          directory,
          references,
          projectOf,
          limits,
          call !== undefined && isFerretCall(call) ? await callerFor(ferretOf(call)) : undefined,
          async () => await everyTerminal.names(),
          name => everyTerminal.hasLimits(name),
        ),
      ),

    'POST /v1/secrets/use': async (call: CallContext): Promise<ApiResponse> => {
      const request = await parseBody(call.request, SecretUseRequestSchema);
      try {
        return jsonResponse(
          await uses.run(
            request,
            await callerFor(ferretOf(call)),
            scopeNoted('use', 'secrets.used', ferretOf(call)),
            undefined,
            queryValue(call.request, TERMINAL_QUERY),
          ),
        );
      } catch (error) {
        return reraise(error);
      }
    },

    // A secret's limits: narrowing applies at once, widening is HELD for the owner by the config service and answered as `held`.
    'PUT /v1/secrets/:name/limits': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, "change a secret's limits");
      // `:name` is the STORED key, as DELETE reads it: the plain name for the machine, `project:<id>:NAME` or `ferret:<id>:NAME`.
      const key = pathSecretKey(call);
      const body = await parseBody(call.request, PutSecretLimitsBodySchema);
      try {
        if (!(await directory.listAll()).some(secret => keyOfRow(secret) === key))
          throw new ApiError(404, `no secret named ${key}`, 'unknown_secret');
        const outcome = await limits.set(key, body);
        if (outcome.kind === 'refused') throw new ApiError(409, outcome.message, 'limits_refused');
        return jsonResponse(SecretLimitsResultSchema.parse(outcome.result));
      } catch (error) {
        return reraise(error);
      }
    },

    'POST /v1/secrets': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'set or replace a secret');
      const request = await parseBody(call.request, PutSecretBodySchema);
      try {
        // Only the owner writes a value, at any scope: a ferret was refused above, before the body was read.
        const target = request.target ?? MACHINE_TARGET;
        const key = scopedKey(target, request.name);
        const stored =
          request.onlyNew === true
            ? await directory.putNew(key, request.value)
            : await directory.put(key, request.value);
        if (stored === undefined)
          throw new ApiError(
            409,
            `${request.name} is already in the secret store. It was left as it is, and the new value was not saved.`,
            'secret_exists',
          );
        const summary: SecretSummary = {
          ...stored,
          name: request.name,
          ...(target.scope === 'machine' ? {} : { scope: target.scope, scopeId: target.id }),
        };
        if (target.scope !== 'machine') scopeNoted('put', 'secrets.changed')(request.name, target.scope);
        changed();
        return jsonResponse(summary);
      } catch (error) {
        return reraise(error);
      }
    },

    'DELETE /v1/secrets/:name': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'delete a secret');
      const key = pathSecretKey(call);
      const name = parseScopedKey(key)?.name ?? key;
      try {
        // The mark goes first: a removal that then fails leaves a secret without its mark (tighter), never a mark without its
        // secret. Marks name machine secrets only, so a project's or a ferret's same-named secret leaves the mark alone.
        if (key === name) await everyTerminal.forget(name);
        if (!(await directory.remove(key))) throw new ApiError(404, `no secret named ${key}`, 'unknown_secret');
        changed();
        return jsonResponse({ name, removed: true });
      } catch (error) {
        return reraise(error);
      }
    },

    // "IN EVERY TERMINAL" (docs/secrets.md). Turning it ON loosens (every ferret can read it), so a governed device proves a
    // passkey FOR THIS ACT, claimed before anything is written, and the owner at the machine is asked nothing; turning it OFF
    // tightens and is free. Neither answers a value.
    'PUT /v1/secrets/:name/every-terminal': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'put a secret in every terminal');
      const name = pathSecretName(call);
      const problem = everyTerminalNameProblem(name);
      if (problem !== undefined) throw new ApiError(400, problem, 'every_terminal_name_refused');
      try {
        if (!(await directory.list()).some(secret => secret.name === name))
          throw new ApiError(404, `no secret named ${name}`, 'unknown_secret');
      } catch (error) {
        return reraise(error);
      }
      // Before the passkey is asked for (and so before a proof is spent): a terminal is an unrestricted shell, so a secret
      // with any host or program limit never goes in every terminal.
      if (everyTerminal.hasLimits(name))
        throw new ApiError(409, everyTerminalLimitedSentence(name), 'every_terminal_limited');
      const act = openLooseningAct(call, 'put a secret in every terminal');
      if ('refused' in act) return act.refused;
      try {
        if (await everyTerminal.mark(name, true)) changed();
        return jsonResponse({ name, everyTerminal: true } satisfies EveryTerminalAnswer);
      } finally {
        act.end();
      }
    },

    'DELETE /v1/secrets/:name/every-terminal': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'take a secret out of every terminal');
      const name = pathSecretName(call);
      if (await everyTerminal.unmark(name)) changed();
      return jsonResponse({ name, everyTerminal: false } satisfies EveryTerminalAnswer);
    },

    // KEEP: a ferret's own secret ends with the ferret unless the owner says so. Nothing is opened, no value is read.
    'POST /v1/secrets/:name/keep': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'keep a ferret secret');
      const key = pathSecretKey(call);
      const parsed = parseScopedKey(key);
      if (parsed?.target.scope !== 'ferret')
        throw new ApiError(400, 'only a ferret secret can be kept: the others do not end', 'invalid_secret_name');
      try {
        if (!(await directory.keep(key))) throw new ApiError(404, `no secret named ${key}`, 'unknown_secret');
        scopeNoted('keep', 'secrets.changed')(parsed.name, 'ferret');
        changed();
        return jsonResponse({ name: parsed.name, kept: true });
      } catch (error) {
        return reraise(error);
      }
    },

    // COPYING TO ANOTHER MACHINE (docs/secrets.md). Three routes over two daemons, all `configure`: the target opens
    // an import and later files a bundle into its store; the source seals chosen values to that import. None of them
    // answers a value — the export answers ciphertext only the target opens.
    'POST /v1/secrets/imports': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'open a secret import');
      const request = await parseBody(call.request, SecretImportOpenRequestSchema);
      try {
        return jsonResponse(SecretImportOfferSchema.parse(await imports.open(request)), 201);
      } catch (error) {
        return reraise(error);
      }
    },

    'POST /v1/secrets/imports/:importId': async (call: CallContext): Promise<ApiResponse> => {
      ownerOnly(call, 'file secrets into the store');
      const importId = pathImportId(call);
      const { bundle } = await parseBody(call.request, SecretImportCompleteRequestSchema);
      // ACCOUNTS AND 2FA SEEDS ARE FILED ONLY WITH THIS MACHINE'S OWN PASSKEY (`import-accounts`, every caller, no exception):
      // the source's passkey is not evidence here, since anyone can seal a bundle of their own to an offer's public key. It is
      // claimed BEFORE the import is spent, bound to the import, the accounts the bundle names and the seeds flag, so a refused
      // or cancelled passkey leaves the import usable until it expires. A copy of secrets alone is unchanged.
      const pending = bundle.accounts === undefined ? undefined : imports.pending(importId);
      if (bundle.accounts !== undefined && pending !== undefined) {
        if (call.governance?.governed !== true)
          throw new ApiError(
            403,
            'filing accounts needs a passkey, which this machine cannot prove: finish the copy from the app on a paired device, where you confirm it with your passkey',
            'forbidden',
          );
        const filing = { accounts: bundle.accounts.ids, seeds: bundle.accounts.seeds };
        const subject = cloneImportSubject({ importId, ...filing });
        if (!claimEveryCallerProof(call, STEP_UP_ACTS.importAccounts, subject))
          return jsonResponse(
            {
              error: 'filing these accounts needs a passkey confirmation for exactly this copy, from this device',
              code: STEP_UP_REQUIRED_CODE,
              demand: {
                capability: 'secrets',
                axis: 'configure',
                act: 'import-accounts',
                subject,
                summary: cloneImportWords({ ...filing, sourceDaemonId: pending.sourceDaemonId }),
              },
            } satisfies StepUpRequiredBody,
            403,
            { 'Cache-Control': 'no-store' },
          );
      }
      try {
        const result = SecretImportResultSchema.parse(await imports.complete(importId, bundle));
        if (result.imported.length > 0) changed();
        return jsonResponse(result);
      } catch (error) {
        return reraise(error);
      }
    },

    'POST /v1/secrets/exports/:importId': async (call: CallContext): Promise<ApiResponse> =>
      await exportSecrets(exports, call),
  } as const;
}
