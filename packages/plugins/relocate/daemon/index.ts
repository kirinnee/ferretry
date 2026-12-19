import { milliseconds } from '@ferretry/std';
import {
  ApiError,
  bytesResponse,
  decodeParameter,
  jsonResponse,
  type CallContext,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  CAPABILITIES,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '@ferretry/core-gate/contract';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { fromBase64Url, WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import {
  BeginRequestSchema,
  ChunkUploadSchema,
  CompleteRequestSchema,
  ExportRequestSchema,
  ImportRequestSchema,
  MOVED_STATE,
  PreflightRequestSchema,
  RECEIVED_STATE,
  RELOCATE_MAX_CHUNK_TEXT,
  ReleaseRequestSchema,
  TargetPreflightRequestSchema,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { kernelCheckout } from './lib/checkout.ts';
import { kernelWorkingTree } from './lib/git-bundle.ts';
import { Importer } from './lib/import.ts';
import { HOST_HOLDER, type Holder, OfferBook, OfferError } from './lib/offer.ts';
import { ExportAuthorizations } from './lib/export-authorization.ts';
import { type MovedLedger, Relocation, RelocateRefused } from './lib/relocation.ts';

/** The request body as JSON, or `undefined` when it is missing or is not JSON (the route then answers 400). */
async function readJson(call: CallContext): Promise<unknown> {
  try {
    return JSON.parse(await call.request.text());
  } catch {
    return undefined;
  }
}

/**
 * Relocate (C-45), daemon half, SOURCE and TARGET routes. It holds no secret and no credential: what it
 * seals is the closed set `contract/wire.ts` lists, to a key the other machine's offer carries, and the app that carries
 * the ciphertext between the two machines can open none of it.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs, uses }) {
    const moved: MovedLedger = {
      completed: async exportId => {
        const read = await kernel.state.read(MOVED_STATE);
        if (!read.ok) throw new Error('the moved ledger could not be read');
        const found = Object.entries(read.value?.moved ?? {}).find(([, entry]) => entry.exportId === exportId);
        if (found === undefined) return undefined;
        const [ferretId, entry] = found;
        return {
          ferretId,
          holder: entry.holder,
          movedTo: { daemonId: entry.daemonId, ferretId: entry.ferretId, at: entry.at },
        };
      },
      get: async ferret => {
        const read = await kernel.state.read(MOVED_STATE);
        if (!read.ok) throw new Error('the moved ledger could not be read');
        return read.value?.moved[ferret];
      },
      record: async (ferret, entry) => {
        const saved = await kernel.state.update(MOVED_STATE, current => ({
          moved: { ...(current?.moved ?? {}), [ferret]: entry },
        }));
        if (!saved.ok) throw new Error('the move could not be durably recorded');
      },
    };
    const crypto = new WebCryptoCloneCrypto();
    const relocation = new Relocation({
      profileSecrets: async runtime => {
        const runtimes = uses.runtimes.current();
        if (runtimes === undefined)
          throw new RelocateRefused(
            409,
            'Runtimes is off, so the launch secret names cannot be checked',
            'move_refused',
          );
        const home = (await runtimes.homes()).find(home => home.runtimes.includes(runtime as never));
        if (home === undefined)
          throw new RelocateRefused(
            409,
            'the runtime profile is unavailable, so its secret names cannot be checked',
            'move_refused',
          );
        return [...new Set(Object.values(home.secretEnv ?? {}).flatMap(value => secretReferencesIn(value)))];
      },
      signer: kernel.signer,
      redaction: kernel.redaction,
      crypto,
      ferrets: needs.ferrets,
      protect: async (ferret, to) => {
        if (needs.ferrets.relocationProtect === undefined)
          throw new RelocateRefused(409, 'this daemon cannot protect a moved-away stub', 'move_refused');
        await needs.ferrets.relocationProtect(ferret, to);
      },
      treeOf: folder => kernelWorkingTree(kernel, folder),
      daemonId: kernel.identity.daemonId,
      clock: kernel.clock,
      moved,
      log: kernel.log.child('relocate'),
    });

    const authorizations = new ExportAuthorizations(kernel.clock);
    const offers = new OfferBook({ crypto, signer: kernel.signer, clock: kernel.clock });
    const importer = new Importer({
      crypto,
      ownDaemonId: kernel.identity.daemonId,
      clock: kernel.clock,
      offers,
      ferrets: needs.ferrets,
      projects: () => uses.projects.current(),
      gitAccounts: () => uses.gitAccounts.current(),
      runtimes: () => uses.runtimes.current(),
      vault: () => uses.vault.current(),
      checkout: kernelCheckout(kernel),
      received: {
        record: async (ferret, entry) => {
          const saved = await kernel.state.update(RECEIVED_STATE, current => ({
            received: { ...(current?.received ?? {}), [ferret]: entry },
          }));
          if (!saved.ok) throw new Error('the received ledger could not be written');
        },
      },
      log: kernel.log.child('relocate'),
    });

    const cancelExpiry = kernel.clock.every(milliseconds(1_000), () => {
      void relocation.expire();
      offers.expire();
      importer.expire();
    });
    kernel.lifecycle.onStop(cancelExpiry);

    const refused = (error: unknown): never => {
      if (error instanceof RelocateRefused || error instanceof OfferError)
        throw new ApiError(error.status, error.message, error.code);
      throw error;
    };
    /** A move reads a working tree, so it also needs `filesystem.use` where grants govern the caller. */
    const mayReadTree = (call: CallContext): void => {
      const governance = call.governance;
      if (governance?.governed !== true) return;
      const decision = governance.decide({ capability: CAPABILITIES.filesystem, axis: 'use' });
      if (!decision.allowed)
        throw new ApiError(403, 'this device may not read a working tree, so it may not move a ferret', 'forbidden');
    };
    /**
     * THE PASSKEY EVERY MOVE OPENS WITH, on each machine (owner decision 2026-12-18, a lead ruling on #3667): a move
     * crosses machines, so a governed device proves a fresh `relocate-ferret` passkey on THIS machine before the
     * step that opens it here — the target's offer and the source's preflight — whatever the unlock and the per-act
     * step-up say. The claim is atomic (one proof, one opening). The machine's own owner is ungoverned and is asked
     * nothing, as for a catalog install. `undefined` means it may go on.
     */
    const askPasskey = (call: CallContext) =>
      call.governance?.governed !== true || call.claimFreshStepUp?.(STEP_UP_ACTS.relocateFerret) === true
        ? undefined
        : passkeyDemanded();
    const passkeyDemanded = () =>
      jsonResponse(
        {
          error: 'moving a ferret needs a passkey confirmation on this machine, from this device',
          code: STEP_UP_REQUIRED_CODE,
          demand: { capability: 'fleet', axis: 'configure', act: STEP_UP_ACTS.relocateFerret },
        } satisfies StepUpRequiredBody,
        403,
      );
    /** Whose transfer this is: the device the SESSION proved (a relayed phone included), never a name in a body. */
    const holderOf = (call: CallContext): Holder => {
      const principal = call.request.principal;
      return principal === undefined ? HOST_HOLDER : `${principal.kind}:${String(principal.holder)}`;
    };
    const param = (call: CallContext, name: string): string => {
      const raw = call.params.get(name);
      const value = raw === undefined ? undefined : decodeParameter(raw);
      if (value === undefined || value === '') throw new ApiError(400, `${name} is missing`, 'bad_request');
      return value;
    };

    const routes = {
      'GET /v1/relocate/:ferretId/held': async (call: CallContext) => {
        mayReadTree(call);
        return jsonResponse(await relocation.held(param(call, 'ferretId')).catch(refused));
      },
      'POST /v1/relocate/exports/release': async (call: CallContext) => {
        mayReadTree(call);
        const body = ReleaseRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'release takes the source ferret id', 'bad_request');
        return jsonResponse(await relocation.release(body.data.ferretId).catch(refused));
      },
      'GET /v1/relocate/moved': async () => {
        const read = await kernel.state.read(MOVED_STATE);
        if (!read.ok) throw new ApiError(500, 'the moved ledger could not be read', 'moved_unreadable');
        return jsonResponse({
          moved: Object.fromEntries(
            Object.entries(read.value?.moved ?? {}).map(([id, entry]) => [
              id,
              { daemonId: entry.daemonId, ferretId: entry.ferretId, at: entry.at },
            ]),
          ),
        });
      },
      'POST /v1/relocate/:ferretId/preflight': async (call: CallContext) => {
        mayReadTree(call);
        const asked = askPasskey(call);
        if (asked !== undefined) return asked;
        const body = PreflightRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'preflight takes the other machine’s signed offer', 'bad_request');
        const preview = await relocation.preflight(param(call, 'ferretId'), body.data.offer).catch(refused);
        // The proof just claimed stands for the export that follows with THIS offer: it is carried, once, to that
        // device's export. A refused preview (bad offer, no such ferret) leaves nothing behind.
        if (call.governance?.governed === true)
          authorizations.grant(holderOf(call), param(call, 'ferretId'), body.data.offer);
        return jsonResponse(preview);
      },
      'POST /v1/relocate/:ferretId/export': async (call: CallContext) => {
        mayReadTree(call);
        const body = ExportRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'export takes the other machine’s signed offer', 'bad_request');
        // The export stops the ferret and seals its data, so it is not left to the preview's manners: a governed device
        // spends the authorization its own preview minted for this ferret and this machine, or proves a fresh passkey.
        if (
          call.governance?.governed === true &&
          !authorizations.spend(holderOf(call), param(call, 'ferretId'), body.data.offer) &&
          call.claimFreshStepUp?.(STEP_UP_ACTS.relocateFerret) !== true
        )
          return passkeyDemanded();
        return jsonResponse(
          await relocation.export(param(call, 'ferretId'), body.data.offer, holderOf(call)).catch(refused),
        );
      },
      'GET /v1/relocate/exports/:exportId/chunks/:index': async (call: CallContext) => {
        mayReadTree(call);
        const index = Number(param(call, 'index'));
        if (!Number.isSafeInteger(index) || index < 0)
          throw new ApiError(400, 'a chunk index is a whole number', 'bad_request');
        try {
          return bytesResponse(
            relocation.chunk(param(call, 'exportId'), index, holderOf(call)),
            'application/octet-stream',
          );
        } catch (error) {
          return refused(error);
        }
      },
      'POST /v1/relocate/exports/:exportId/complete': async (call: CallContext) => {
        mayReadTree(call);
        const body = CompleteRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'complete takes where the ferret went', 'bad_request');
        return jsonResponse(
          await relocation.complete(param(call, 'exportId'), body.data, holderOf(call)).catch(refused),
        );
      },
      'POST /v1/relocate/offers': async (call: CallContext) => {
        mayReadTree(call);
        const asked = askPasskey(call);
        if (asked !== undefined) return asked;
        return jsonResponse(await offers.open(holderOf(call)).catch(refused));
      },
      'POST /v1/relocate/offers/:offerId/preflight': async (call: CallContext) => {
        mayReadTree(call);
        const body = TargetPreflightRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'preflight takes what the ferret needs', 'bad_request');
        return jsonResponse(await importer.preflight(param(call, 'offerId'), body.data, holderOf(call)).catch(refused));
      },
      'POST /v1/relocate/offers/:offerId/begin': async (call: CallContext) => {
        mayReadTree(call);
        const body = BeginRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'begin takes the header the source sealed with', 'bad_request');
        return jsonResponse(await importer.begin(param(call, 'offerId'), body.data, holderOf(call)).catch(refused));
      },
      'GET /v1/relocate/offers/:offerId/chunks': async (call: CallContext) => {
        mayReadTree(call);
        try {
          return jsonResponse(importer.status(param(call, 'offerId'), holderOf(call)));
        } catch (error) {
          return refused(error);
        }
      },
      'POST /v1/relocate/offers/:offerId/cancel': async (call: CallContext) => {
        mayReadTree(call);
        try {
          importer.cancel(param(call, 'offerId'), holderOf(call));
        } catch (error) {
          return refused(error);
        }
        return jsonResponse({});
      },
      'PUT /v1/relocate/offers/:offerId/chunks/:index': async (call: CallContext) => {
        mayReadTree(call);
        const index = Number(param(call, 'index'));
        if (!Number.isSafeInteger(index) || index < 0)
          throw new ApiError(400, 'a chunk index is a whole number', 'bad_request');
        let text: string;
        try {
          text = await call.request.text(RELOCATE_MAX_CHUNK_TEXT + 64);
        } catch {
          throw new ApiError(413, "a chunk is larger than a move's chunk size", 'body_too_large');
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
        const body = ChunkUploadSchema.safeParse(parsed);
        const bytes = body.success ? fromBase64Url(body.data.chunk) : null;
        if (bytes === null) throw new ApiError(400, 'a chunk is base64url ciphertext', 'bad_request');
        try {
          await importer.receive(param(call, 'offerId'), index, bytes, holderOf(call));
        } catch (error) {
          return refused(error);
        }
        return jsonResponse({ index });
      },
      'POST /v1/relocate/offers/:offerId/import': async (call: CallContext) => {
        mayReadTree(call);
        const body = ImportRequestSchema.safeParse(await readJson(call));
        if (!body.success) throw new ApiError(400, 'import takes the header the source sealed with', 'bad_request');
        return jsonResponse(await importer.import(param(call, 'offerId'), body.data, holderOf(call)).catch(refused));
      },
      'GET /v1/relocate/offers/:offerId/outcome': async (call: CallContext) => {
        mayReadTree(call);
        try {
          return jsonResponse(importer.outcome(param(call, 'offerId'), holderOf(call)));
        } catch (error) {
          return refused(error);
        }
      },
      'POST /v1/relocate/imports/:ferretId/start': async (call: CallContext) => {
        mayReadTree(call);
        const id = param(call, 'ferretId');
        const received = await kernel.state.read(RECEIVED_STATE);
        if (!received.ok || received.value?.received[id] === undefined)
          throw new ApiError(
            409,
            'the imported origin could not be confirmed; keep the receipt and recover explicitly',
            'import_unconfirmed',
          );
        const resumed = await needs.ferrets.resume(id as never, undefined, { origin: { kind: 'person' } });
        if (!resumed.ok) throw new ApiError(409, resumed.error.reason, 'start_refused');
        return jsonResponse({});
      },
    } satisfies Record<string, RouteHandler>;

    return { routes };
  },
});
