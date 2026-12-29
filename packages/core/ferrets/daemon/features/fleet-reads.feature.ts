import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, decodeParameter, headerValue, jsonResponse } from '@ferretry/kernel/contract';
import {
  type FerretId,
  FerretLiveReadSchema,
  FerretResultReadSchema,
  SubtreeViewSchema,
} from '../../contract/index.ts';
import { CausesAnswerSchema } from '../../contract/causes.ts';
import { ConditionalFleetList } from '../lib/fleet-list/conditional.ts';
import { milliseconds } from '@ferretry/std';
import { liveRead } from '../lib/protocol/session-subtree.ts';
import { SessionStateSchema } from '../lib/protocol/session.ts';
import type { SessionId } from '../lib/session-id.ts';
import { SubtreeService } from '../lib/session/pack/subtree.ts';
import { hiddenFromLiveList } from '../modules/archive.ts';
import { chainMarks } from '../lib/remote/index.ts';
import { callerFerret, NOT_OWN_FERRET_CODE } from './caller.ts';
import { readResult } from '../lib/ferrets/read-result.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** The longest the live list waits for the records and the archive to load: well inside Bun's socket idle timeout. */
const LIST_READY_WAIT_MS = 4_000;
/** What the CLI and the app already treat as "starting" (code `daemon_starting`, 503): retry, never "the daemon is down". */
const STILL_STARTING = 'the daemon is still starting; try again in a moment';

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, service, ready, storeLoaded, pathFerret, mayAct, isArchived, sessionStore } = f;
  const { outdated, displayModelOf, ingestEvidenceOf } = f;
  const outdatedMarks = chainMarks(outdated.marks, () => f.late.linkMarks);
  const fleetList = new ConditionalFleetList();
  // G24: the same bounded read as today's subtree API, masked whole before excerpts are cut.
  const subtree = new SubtreeService(registry, {
    nowMs: () => kernel.clock.nowMs(),
    model: displayModelOf,
    lines: async ferret => (await service.sitrep(ferret))?.lines ?? [],
    redact: texts => kernel.redaction.read(scope => texts.map(text => scope.text(text))),
  });

  return {
    routes: {
      // The LIVE list: a ferret the archive took out of the live set is left out (nothing is deleted: its record, its
      // documents and `GET /v1/ferrets/:id` stay, and a write brings it back); `GET /v1/archived-sessions` lists it.
      'GET /v1/ferrets': async call => {
        // Bounded: at 10,000 sessions a boot outlasts the socket's idle timeout, and a request that waits it out is dropped
        // with no answer, which reads as "the daemon is dead". Past the bound it says it is still starting.
        let cancel = (): void => {};
        const late = new Promise<'late'>(resolve => {
          cancel = kernel.clock.after(milliseconds(LIST_READY_WAIT_MS), () => resolve('late'));
        });
        try {
          const loaded = ready().then(() => storeLoaded.catch(() => undefined));
          if ((await Promise.race([loaded.then(() => 'ready' as const), late])) === 'late')
            throw new ApiError(503, STILL_STARTING, 'daemon_starting');
        } finally {
          cancel();
        }
        // Hidden only while ARCHIVED AND STOPPED: a ferret the record holds in any other state is live whatever the archive
        // flag says (an adopted live pane writes only the record, and a revival's document write may still be on its way).
        const live = (await service.list()).filter(
          summary => !hiddenFromLiveList(summary.state, isArchived(summary.id)),
        );
        return fleetList.answer(
          await outdatedMarks.list(live),
          headerValue(call.request, 'if-none-match'),
          call.request.build,
        );
      },
      'GET /v1/ferrets/:ferretId/subtree': async call => {
        const id = await pathFerret(call);
        mayAct(call, id);
        const view = await subtree.view(id);
        if (view === undefined) throw new ApiError(404, `no ferret ${id}`, 'not-found');
        return jsonResponse(SubtreeViewSchema.parse(view));
      },
      'GET /v1/ferrets/:ferretId': async call => {
        const id = await pathFerret(call);
        const summary = await service.get(id);
        // `pathFerret` already refused an id the registry does not hold; a ferret gone in between is still a 404 with a
        // sentence, never a 200 with no body.
        if (summary === undefined) throw new ApiError(404, `no ferret ${id}`, 'not-found');
        // What the harness reports running rides this one read (the list does not open documents), so the composer names a
        // model the ferret was never pinned to, and a switch typed into the pane.
        const reported = SessionStateSchema.safeParse(
          await sessionStore.readState(id as unknown as SessionId).catch(() => undefined),
        );
        const observedModel = reported.success ? reported.data.observedModel?.trim() : undefined;
        const evidenceAt = reported.success ? reported.data.observedModelEvidenceAt : undefined;
        const marked = await outdatedMarks.one(summary);
        return jsonResponse({
          ...marked,
          ...(observedModel ? { observedModel } : {}),
          // The marker rides only with a model it describes.
          ...(observedModel && evidenceAt ? { observedModelEvidenceAt: evidenceAt } : {}),
        });
      },
      // Why a ferret in the start line has not started: the line's own sentence, or nothing (it is not waiting there, or it
      // runs). For one that never ran: whether its first message and its files are still kept and why it was not sent, never the message. A read of the one ferret,
      // so whoever may read it may read this.
      'GET /v1/ferrets/:ferretId/start-wait': async call => {
        const id = await pathFerret(call);
        const note = f.late.startLine?.noteOf(id);
        if (note !== undefined) return jsonResponse({ note });
        return jsonResponse(await service.firstMessageKept(id));
      },
      // The stored last screen, through the same gated and re-masked read the API gives other plugins: `lastSnapshot`
      // refuses a caller that may not touch the ferret before the file is opened and masks with the Vault's values now.
      'GET /v1/ferrets/:ferretId/last-screen': async call => {
        const id = await pathFerret(call);
        const screen = await service.lastSnapshot(id, ferretOf(call));
        if (screen === undefined)
          throw new ApiError(409, `ferret ${id} has no stored last screen to read`, 'stored_snapshot_unavailable');
        return jsonResponse({ screen });
      },
      // Who started, stopped and revived this ferret and why, from the causes written before each act: what `fy status`
      // says when nobody can tell why a ferret vanished or came back.
      'GET /v1/ferrets/:ferretId/causes': async call =>
        jsonResponse(
          CausesAnswerSchema.parse({
            causes: (await service.core.ports.causes?.recent(await pathFerret(call))) ?? [],
          }),
        ),
      // What a finished ferret reported with `signal done`: its words, masked whole and bounded (`readResult`). A person reads
      // any ferret's; a ferret only its own and its helpers' — and an id that is not its to read answers exactly as one that
      // is not there, so the refusal tells it nothing about the fleet. A read: nothing is written, nothing is brought back.
      'GET /v1/ferrets/:ferretId/result': async call => {
        const own = callerFerret(call);
        let id: FerretId;
        if (own === undefined) id = await pathFerret(call);
        else {
          const named = decodeParameter(call.params.get('ferretId') ?? '') ?? '';
          const refused = (): ApiError =>
            new ApiError(
              403,
              `a ferret reads only its own result and its helpers’, and ${named} is neither`,
              NOT_OWN_FERRET_CODE,
            );
          const found = await pathFerret(call).catch((error: unknown) => {
            if (error instanceof ApiError && [400, 404, 409].includes(error.status)) throw refused();
            throw error;
          });
          if (!registry.mayTouch(own, found)) throw refused();
          id = found;
        }
        const read = await readResult(
          {
            ferret: async ferret => await service.get(ferret),
            summary: async ferret => await service.finishedSummary(ferret),
            redaction: kernel.redaction,
          },
          id,
        );
        if (read === undefined) throw new ApiError(404, `no ferret ${id}`, 'not-found');
        return jsonResponse(FerretResultReadSchema.parse(read));
      },
      'GET /v1/ferrets/:ferretId/live': async call =>
        jsonResponse(FerretLiveReadSchema.parse(liveRead(await ingestEvidenceOf(await pathFerret(call))))),
    },
  };
}

export default { id: 'fleet-reads', register } satisfies FerretsFeature;
