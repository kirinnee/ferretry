import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  headerValue,
  jsonResponse,
  queryValue,
} from '@ferretry/kernel/contract';
import {
  type FerretId,
  START_NEVER_RAN,
  startFingerprintText,
  type StartRequest,
  TerminalRoots,
} from '../../contract/index.ts';
import { agentAddressName, ambiguousAgentAddressMessage } from '../../contract/agent-address.ts';
import { confirmRestore } from '../lib/route-security/restore.ts';
import { conversationCopyRefusal } from '../lib/route-security/conversation-copy.ts';
import { terminalLaunchRefusal } from '../lib/route-security/launch.ts';
import { stateHomeLaunchRefusal } from '../lib/route-security/state-home.ts';
import { callerIsAgent, launchOriginOf } from '../lib/ferrets/launch-origin.ts';
import { refuseFerretsTerminal } from '../lib/ferrets/terminal-start.ts';
import { mintLinkedAuthority } from '../lib/ferrets/linked-authority.ts';
import { FY_REQUEST_ID_HEADER } from '../lib/protocol/headers.ts';
import { WARDEN_LABEL } from '../lib/session/peers/warden-lifecycle.ts';
import { RENAME_HTTP } from '../lib/ferrets/service.ts';
import {
  CARD_MOVED,
  cardHolds,
  signedBrief,
  startedLine,
  TOP_LEVEL_ACT,
  TOP_LEVEL_CODE,
  topLevelCard,
  topLevelRefusal,
} from '../lib/ferrets/top-level-start.ts';
import { asksTopLevel, parseRenameBody, parseResumeBody, parseStartBody, parseStopBody } from '../lib/ferrets/wire.ts';
import { FerretTagError, type FerretTagErrorCode } from '../lib/ferret-tags/index.ts';
import { AUDIT_KINDS, type AuditActor } from '@ferretry/core-gate/contract';
import { FLEET_START } from '../../manifest/kit.ts';
import { callerFerret, causeActorOf, resumeActorOf, scriptsOf, tagSetterOf } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** Who asked, as Gate stamped it (device, ferret or admin): a request id is a namespace per principal. */
const AutoPreviewBodySchema = z.strictObject({
  model: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
});

const TAG_REFUSALS: Readonly<Record<FerretTagErrorCode, { readonly status: number; readonly code: string }>> = {
  full: { status: 409, code: 'tag_limit' },
  owner: { status: 403, code: 'owner_only' },
  unreadable: { status: 503, code: 'tags_unreadable' },
};

function refuseTags(error: unknown): never {
  if (!(error instanceof FerretTagError)) throw error;
  const { status, code } = TAG_REFUSALS[error.code];
  throw new ApiError(status, error.message, code);
}

const principalOf = (call: CallContext): string => `http:${call.actor}`;

/** What a resume from a terminal or by a ferret answers when it went past a first message that was never sent. */
const RUNS_WITHOUT_ITS_TASK =
  'It runs, but its first message was never sent to it, because it was stopped first. Send that message again.';

/** Who the security log says allowed a top-level start: the device that pressed, from Gate's standing alone. */
const presserOf = ({ credential }: CallContext): AuditActor =>
  credential?.tokenClass === 'device' ? { kind: 'device', deviceId: credential.principal.holder } : { kind: 'host' };

function register(f: FerretsContext): FeatureContribution | undefined {
  const {
    kernel,
    hooks,
    registry,
    service,
    ferretTags,
    publishChanged,
    startGate,
    reservations,
    ready,
    pathFerret,
    mayAct,
    body,
    parseJson,
    stateHomeReach,
    knownLaunchRoots,
    projectNameOf,
  } = f;
  const noticeOf = (id: FerretId): { readonly notice?: string } => {
    const notice = registry.detailsOf(id)?.notice;
    return notice === undefined ? {} : { notice };
  };

  /**
   * A stop ends something, so a NAME is enough only when exactly one record holds it, in ANY state: the shared address
   * rule lets a live holder win over a stopped one, which would stop the ferret the caller did not mean. An exact id is
   * never ambiguous.
   */
  const refuseSharedName = (call: CallContext): void => {
    const raw = decodeParameter(call.params.get('ferretId') ?? '');
    if (raw === undefined || raw === '') return;
    const records = registry.list().map(ferret => ({ id: ferret.id, name: ferret.name, status: ferret.state }));
    if (records.some(ferret => ferret.id === raw.trim())) return;
    const name = agentAddressName(raw);
    const holders = records.filter(ferret => ferret.name?.trim().toLowerCase() === name);
    if (holders.length > 1) throw new ApiError(409, ambiguousAgentAddressMessage(name, holders), 'ambiguous_name');
  };

  /** SHA-256 hex of the exact body text, matching the digest the protocol client computes (today's `payloadDigests`). */
  const payloadDigest = (text: string): string =>
    createHash('sha256').update(startFingerprintText(text), 'utf8').digest('hex');
  const startFailure = (failure: { readonly code: string; readonly reason: string; readonly over?: true }): never => {
    const status =
      failure.code === 'refused' || failure.code === 'unservable_model'
        ? 409
        : failure.code === 'folder'
          ? 400
          : failure.code === 'harness_not_installed'
            ? 422
            : failure.code === 'state_home'
              ? 403
              : 503;
    throw new ApiError(status, failure.reason, failure.over === true ? START_NEVER_RAN : failure.code);
  };

  /** The request id every start carries: a retry of the same one answers the ferret it already started. */
  const requestIdOf = (call: CallContext): string => {
    const requestId = headerValue(call.request, FY_REQUEST_ID_HEADER)?.trim();
    if (requestId === undefined || requestId === '')
      throw new ApiError(
        400,
        `a start must carry ${FY_REQUEST_ID_HEADER}: without it a retried request starts a second session`,
        'missing_request_id',
      );
    return requestId;
  };

  /**
   * A FERRET ASKS FOR A START WITH NO LEAD (docs/pack-mode.md). Always a no here, which carries what the owner's yes would run: the start as it is
   * held now, by the person who presses, behind the same rights and fences as a start of their own.
   */
  const askForTopLevel = async (call: CallContext, own: FerretId, given: Omit<StartRequest, 'by'>): Promise<never> => {
    topLevelRefusal(given, registry.get(own)?.mode === 'interactive' ? 'interactive' : 'auto');
    // A login can have fast mode saved as on, and it costs more: where the ferret did not ask for it, the new one starts without, so the question hides no cost.
    const fast = given.options?.fast === true;
    const asked = { ...given, options: { ...given.options, mode: 'interactive' as const, fast } };
    const nameOf = (id: FerretId): string => registry.get(id)?.name ?? 'a ferret';
    const asker = nameOf(own);
    const lead = registry.get(own)?.parent;
    // A ferret held to secure browsing can not step out of it through a start with no lead: what it would hand to a helper goes along.
    const secure = registry.detailsOf(own)?.options?.secureBrowser === true || asked.options?.secureBrowser === true;
    const settled = await service.settleStart({
      ...asked,
      ...(secure ? { options: { ...asked.options, secureBrowser: true } } : {}),
      by: 'owner',
    });
    if (!settled.ok) return startFailure(settled.error);
    const project = await projectNameOf(asked.folder);
    // Answered once it is recorded, as the app's own starts are: the one who pressed does not wait for a program to come up.
    const held: StartRequest = {
      ...settled.value.request,
      prompt: signedBrief(asked.prompt ?? '', asker),
      detach: true,
    };
    call.wouldPass?.({
      act: TOP_LEVEL_ACT,
      capability: FLEET_START,
      longest: 2_000,
      card: topLevelCard({
        asked,
        settled: settled.value,
        asker,
        secure,
        ...(lead === undefined ? {} : { lead: nameOf(lead) }),
        ...(project === undefined ? {} : { project }),
      }),
      run: async yes => {
        // The owner said yes to the login, the model and the rights that stood on the card: with others it is another question.
        const now = await service.settleStart(held);
        if (!now.ok) return jsonResponse({ refused: now.error.reason });
        if (!cardHolds(settled.value, now.value)) return jsonResponse({ refused: CARD_MOVED, gone: true });
        // Who wrote it is still a ferret: the fence of the state home is asked as for one, now as it was then.
        await stateHomeLaunchRefusal(true, stateHomeReach, held.folder);
        await terminalLaunchRefusal(yes, held, knownLaunchRoots);
        const linked = mintLinkedAuthority(yes);
        const gated = await startGate.start(
          held,
          launchOriginOf(yes),
          { principal: principalOf(yes), requestId: requestIdOf(yes), digest: payloadDigest(JSON.stringify(held)) },
          { ...(linked === undefined ? {} : { linked }) },
        );
        await f.needs.gate.audit({
          event: AUDIT_KINDS['session.opened'],
          actor: presserOf(yes),
          outcome: gated.ok ? 'succeeded' : 'failed',
          ...(gated.ok ? { subject: gated.value.ferret } : {}),
          detail: { action: 'start', askedBy: own, consent: 'owner-yes' },
        });
        if (!gated.ok)
          return jsonResponse({
            refused: gated.error.code === 'digest-mismatch' ? 'press it again' : gated.error.reason,
          });
        return jsonResponse({
          told: `It is :${nameOf(gated.value.ferret)}, at the top level. It is not your helper: write to it with send, as to any other ferret.`,
          did: startedLine(nameOf(gated.value.ferret)),
        });
      },
    });
    throw new ApiError(403, "a ferret starts a top-level ferret only with the owner's yes, each time", TOP_LEVEL_CODE);
  };

  const scripts = scriptsOf({ kernel, hooks, registry });
  return {
    routes: {
      'POST /v1/ferrets': async call => {
        await ready();
        const text = await call.request.text();
        const json = parseJson(text);
        const parsed = parseStartBody(json);
        const own = callerFerret(call);
        const topLevel = asksTopLevel(json);
        if (own === undefined && !callerIsAgent(call))
          await refuseFerretsTerminal(call, topLevel, {
            daemonId: kernel.identity.daemonId,
            handOf: hooks.contributions(TerminalRoots).find(entry => entry.item.handOf !== undefined)?.item.handOf,
            nameOf: id => registry.get(id as FerretId)?.name,
          });
        if (topLevel && parsed.parent !== undefined)
          throw new ApiError(400, 'a top-level ferret has no lead: leave the parent out', 'invalid_request');
        if (topLevel && own === undefined && callerIsAgent(call))
          throw new ApiError(
            403,
            'only the owner, or a ferret with their yes, starts a top-level ferret',
            'owner_only',
          );
        // Today's `lineageOf` (G12): a ferret starts only its own helpers. Naming any other parent is refused; naming
        // none is filled from its token below, so a ferret never starts a parent-less ferret. The owner (no ferret on the
        // call) may start under any parent, which must exist, or none.
        if (own !== undefined && parsed.parent !== undefined && parsed.parent !== own)
          throw new ApiError(
            403,
            'a ferret starts sessions only as its own children; leave the parent out, the daemon reads it from your session',
            'parent_mismatch',
          );
        if (own === undefined && parsed.parent !== undefined && registry.get(parsed.parent) === undefined)
          throw new ApiError(404, `there is no ferret ${parsed.parent} to start a helper of`, 'unknown_parent');
        // The Warden's own label marks the Warden's tree (exempt from the helper limits and supervision); only the Warden
        // starts under it, so an agent asking for it is refused, as today.
        if (parsed.options?.label?.trim() === WARDEN_LABEL && callerIsAgent(call))
          throw new ApiError(
            403,
            'only the Warden starts a ferret under its own label; leave --label out',
            'owner_only',
          );
        // An agent never starts inside the state home (the kernel's name-and-link fence AND its bound-directory identity):
        // 403 there, 503 where the kernel cannot tell. A person is unaffected.
        await stateHomeLaunchRefusal(callerIsAgent(call), stateHomeReach, parsed.folder);
        if (topLevel && own !== undefined) return await askForTopLevel(call, own, parsed);
        // What counts as a known project: Projects' registered folders plus the managed worktree root. Read at each start;
        // a throw from Projects answers 503 `launch_roots_unavailable` (it cannot classify), never "outside".
        await terminalLaunchRefusal(call, parsed, knownLaunchRoots);
        // Copying the owner's computer history in is its own act: a device is stepped up for it, not only for the start.
        conversationCopyRefusal(call, parsed);
        // A start is IDEMPOTENT on its request id (today's retry contract): the same id and body answer the ferret it
        // already started; the same id with another body is a conflict, never a second ferret. The gate (not this route)
        // reserves the id before anything is spawned and runs one start per id at a time, so a loop's in-process start is
        // held to the same rule and a crash between the pane and the record replays onto the one ferret.
        const requestId = requestIdOf(call);
        // Secure browsing (a helper's inheritance, a project's default) is decided in `FerretsService.start`, which every start
        // passes, so this route says nothing of it.
        const linked = mintLinkedAuthority(call);
        const gated = await startGate.start(
          {
            ...parsed,
            // A ferret's start is its helper: the parent is the caller, never a value from the request.
            ...(own === undefined ? {} : { parent: own }),
            by: own === undefined ? 'owner' : 'ferret',
          },
          // Who the start is FOR is the admitted credential's, as the state-home check above judged it.
          launchOriginOf(call),
          { principal: principalOf(call), requestId, digest: payloadDigest(text) },
          // The authority to run it on a linked machine, only from an admitted person's call (an agent's mints none).
          { ...(linked === undefined ? {} : { linked }) },
        );
        if (!gated.ok) {
          if (gated.error.code === 'digest-mismatch')
            throw new ApiError(
              409,
              `request id ${JSON.stringify(requestId)} already started a different ferret`,
              'request_id_reused',
            );
          return startFailure(gated.error);
        }
        const answer = { id: gated.value.ferret, ...noticeOf(gated.value.ferret) };
        return gated.value.replayed ? jsonResponse(answer) : jsonResponse(answer, 201);
      },
      // Four segments deep with a literal third, so `by-request` can never be mistaken for a ferret id (R-0187).
      'GET /v1/ferrets/by-request/:requestId': async call => {
        await ready();
        const id = decodeParameter(call.params.get('requestId') ?? '');
        if (id === undefined || id === '')
          throw new ApiError(400, 'the request id in the path is not usable', 'invalid_request_id');
        const digest = call.request.query.get('payload')?.[0]?.trim() ?? '';
        if (digest === '')
          throw new ApiError(
            400,
            'a recovery read must carry ?payload=<sha-256 of the start body>: without it any caller could ask which session a request id produced',
            'missing_payload_digest',
          );
        const held = await reservations.peek(principalOf(call), id);
        if (!held.ok) throw new ApiError(503, held.error.reason, held.error.code);
        if (held.value !== undefined && held.value.digest !== digest)
          throw new ApiError(409, `request id ${JSON.stringify(id)} started a different ferret`, 'request_id_reused');
        const summary = held.value === undefined ? undefined : await service.get(held.value.ferret);
        if (summary === undefined)
          throw new ApiError(404, `no start by this daemon carries request id ${JSON.stringify(id)}`, 'not-found');
        return jsonResponse(summary);
      },
      // What `fy new --auto` would use, said BEFORE it starts: the same right as a start, reads only, writes and spends nothing.
      'POST /v1/ferrets/auto-preview': async call => {
        await ready();
        const asked = AutoPreviewBodySchema.safeParse(parseJson(await call.request.text()));
        if (!asked.success)
          throw new ApiError(400, 'the preview takes only a model, a harness and an effort', 'bad_request');
        return jsonResponse(
          await service.previewAuto({
            by: callerIsAgent(call) ? 'ferret' : 'owner',
            ...(asked.data.model === undefined ? {} : { model: asked.data.model }),
            ...(asked.data.harness === undefined ? {} : { harness: asked.data.harness }),
            ...(asked.data.effort === undefined ? {} : { effort: asked.data.effort }),
          }),
        );
      },
      'POST /v1/ferrets/:ferretId/stop': async call => {
        refuseSharedName(call);
        const id = await pathFerret(call);
        mayAct(call, id);
        const how = queryValue(call.request, 'how') === 'now' ? 'now' : 'polite';
        const { reason } = parseStopBody(await body(call));
        // Who asked is Gate's standing: only the owner's stop sticks.
        await service.stop(id, how, reason, { kind: 'stopped' }, causeActorOf(call));
        return jsonResponse({ id, state: registry.get(id)?.state });
      },
      'POST /v1/ferrets/:ferretId/resume': async call => {
        const id = await pathFerret(call);
        mayAct(call, id);
        const { message, firstMessage } = parseResumeBody(await body(call));
        const actor = resumeActorOf(call);
        // Words a script sent along are its own, and the ferret reads them under the line that says so.
        const script = message === undefined ? undefined : await scripts(call);
        const resumed = await service.resume(id, message, {
          confirmRestore: confirmRestore(call, callerIsAgent(call)),
          actor,
          ...(script === undefined ? {} : { script }),
          ...(firstMessage === true
            ? { sendFirst: true as const }
            : actor === 'device' || actor === 'admin-ui'
              ? { leaveFirst: true as const }
              : {}),
          origin: launchOriginOf(call),
        });
        if (!resumed.ok) return startFailure(resumed.error);
        // The app shows the words with their button; whoever has no page is told in the answer that the ferret runs without its task.
        const unsent =
          actor !== 'device' && actor !== 'admin-ui' && (await service.firstMessageKept(id)).messageNotSent;
        const said = [noticeOf(resumed.value).notice, unsent === true ? RUNS_WITHOUT_ITS_TASK : undefined];
        const notice = said.filter(each => each !== undefined).join(' ');
        return jsonResponse({ id: resumed.value, ...(notice === '' ? {} : { notice }) });
      },
      'DELETE /v1/ferrets/:ferretId/first-message': async call => {
        const id = await pathFerret(call);
        mayAct(call, id);
        return jsonResponse({ dropped: await service.dropFirstMessage(id) });
      },
      'POST /v1/ferrets/:ferretId/rename': async call => {
        const id = await pathFerret(call);
        mayAct(call, id);
        const { tags, ...names } = parseRenameBody(await body(call));
        if (tags !== undefined) {
          await ferretTags.change(id, tags, tagSetterOf(call)).catch(refuseTags);
          // Tags are not in the registry, so nothing else says the ferret moved (as with a pin).
          publishChanged(id);
          return jsonResponse(await service.get(id));
        }
        const renamed = await service.rename(id, names);
        if (!renamed.ok) {
          const refusal = RENAME_HTTP[renamed.error.failure];
          throw new ApiError(refusal.status, renamed.error.message, refusal.code);
        }
        return jsonResponse(renamed.value);
      },
      'POST /v1/ferrets/:ferretId/revoke-credential': async call => {
        const id = await pathFerret(call);
        return jsonResponse({ id, revoked: await service.revokeToken(id) });
      },
    },
  };
}

export default { id: 'lifecycle', register } satisfies FerretsFeature;
