/**
 * The routes a person changes one login through (today's reviewed `credential.*` changes, owned by Logins).
 *
 * Staging holds a change and answers what applying it would do; applying consumes exactly that held change and
 * reads a request body only when that change names a new key: the key itself, for the secret store alone, from a caller that may
 * add secrets too (`fleet.configure` does not stand in for `secrets.configure`). Both are `fleet.configure` (in the manifest): a governed caller needs the live
 * passkey step-up before a login is added, labelled, switched, signed out or removed.
 */
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { cap, openLooseningAct } from '@ferretry/core-gate/contract';
import {
  LoginChangeKeySchema,
  LoginChangeOutcomeSchema,
  LoginChangeSchema,
  LoginChangeViewSchema,
} from '../../../contract/index.ts';
import { LoginChangeError, type LoginChangeService, newKeyOf } from '../changes/service.ts';
import { parseBody } from './body.ts';

export type LoginChangesSubsystem = Pick<LoginChangeService, 'stage' | 'view' | 'takesBack' | 'apply' | 'discard'>;

/** `404` for a change nobody holds, `409` for every other refusal: a client branches on the CODE. */
const refusal = (error: LoginChangeError): ApiError =>
  new ApiError(error.code === 'login_change_unknown' ? 404 : 409, error.message, error.code);

async function answer(work: () => Promise<unknown> | unknown, parse: (value: unknown) => unknown) {
  try {
    return jsonResponse(parse(await work()));
  } catch (error) {
    if (error instanceof LoginChangeError) throw refusal(error);
    throw error;
  }
}

/** Throws, before anything is written, when this caller may not add a secret. No standing fails closed. */
function assertMayAddSecrets(governance: CallContext['governance']): void {
  const decision = governance?.decide(cap('secrets', 'configure'));
  if (decision?.allowed === true) return;
  throw new LoginChangeError(
    'login_change_refused',
    decision?.refusal === 'step-up-required'
      ? 'To add a key from this device, unlock this machine with your passkey and save again; nothing was changed'
      : 'This device may not add secrets to the secret store; nothing was changed',
  );
}

const changeId = (params: ReadonlyMap<string, string>): string => {
  const id = decodeParameter(params.get('changeId') ?? '') ?? '';
  if (id === '') throw new ApiError(400, 'the change id in the path is not usable', 'bad_request');
  return id;
};

/** The paired device whose request this is, by the key Gate proved; nobody at the machine itself, whose removals ask nothing, and no agent. */
const deviceOf = ({ credential }: Pick<CallContext, 'credential'>): string | undefined =>
  credential?.tokenClass === 'device' ? credential.principal.holder : undefined;

export function changeRoutes(subsystem: LoginChangesSubsystem) {
  return {
    'POST /v1/logins/changes': (async call =>
      await answer(
        async () => await subsystem.stage(await parseBody(call.request, LoginChangeSchema), { by: deviceOf(call) }),
        value => LoginChangeViewSchema.parse(value),
      )) satisfies RouteHandler,
    // A person who closed the passkey window, or the card, gives the held change back at once: nothing else frees it before it expires.
    'DELETE /v1/logins/changes/:changeId': (async call => {
      subsystem.discard(changeId(call.params), 'route', deviceOf(call));
      return jsonResponse({ discarded: true });
    }) satisfies RouteHandler,
    'POST /v1/logins/changes/:changeId/apply': (async call => {
      try {
        const id = changeId(call.params);
        const { addsSecretReferences, change } = subsystem.view(id);
        if (newKeyOf(change) !== undefined) assertMayAddSecrets(call.governance);
        const key =
          newKeyOf(change) === undefined ? undefined : (await parseBody(call.request, LoginChangeKeySchema)).key;
        // The added reference comes from the held derived writes, including preset metadata, never the request's input shape. A
        // removal is held by the config layer for whoever may not loosen, so the page asks once, before the write; only a device that
        // takes back its own fresh add is not asked (`fresh-adds.ts`).
        const by = deviceOf(call);
        const act =
          change.kind === 'login.remove' && !(await subsystem.takesBack(id, by))
            ? openLooseningAct(call, 'remove this login', id)
            : addsSecretReferences === true
              ? openLooseningAct(call, 'save this login change', id)
              : undefined;
        if (act !== undefined && 'refused' in act) return act.refused;
        try {
          return jsonResponse(LoginChangeOutcomeSchema.parse(await subsystem.apply(id, 'route', by, key)));
        } finally {
          act?.end();
        }
      } catch (error) {
        if (error instanceof LoginChangeError) throw refusal(error);
        throw error;
      }
    }) satisfies RouteHandler,
  };
}
