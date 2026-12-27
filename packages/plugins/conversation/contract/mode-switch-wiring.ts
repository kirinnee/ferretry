import { callerIsAgent, ferretOf } from '@ferretry/core-gate/contract';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import {
  ApiError,
  type CallContext,
  callerOf,
  decodeParameter,
  isPerson,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { carriedNoteId } from '@ferretry/core-mailbox/contract';
import type { ConversationApi } from './port.ts';
import { ModePatchSchema, type ModeSwitchLines, ModeSwitchError, ModeSwitchService } from './mode-switch.ts';

/**
 * What every part's switch (Work, Topics) builds around the one {@link ModeSwitchService}: whether a ferret has it on, the service over a stored
 * switch and the line left through Conversation, and the two routes. A part names itself and brings its store; nothing else is its own.
 */

/** What the switch records. */
export interface ModeStore {
  recorded(ferret: string): Promise<boolean | undefined>;
  write(ferret: string, enabled: boolean, at: string): Promise<void>;
}

/**
 * Whether a part is on for a ferret. A helper follows its lead, up to the ferret with no parent. A switch that cannot be read counts as ON by
 * default, because a thing too many loses nothing; `unreadable: 'throw'` lets the failure through, for a part whose off shuts a RIGHT (Topics: its
 * readers of a right take a throw as off, and the ones that make a thing take it as on). The walk is bounded, so a loop in the records ends it.
 */
export const modeOnFor =
  (store: Pick<ModeStore, 'recorded'>, ferrets: Pick<FerretsApi, 'get'>, unreadable: 'on' | 'throw' = 'on') =>
  async (ferret: string): Promise<boolean> => {
    try {
      let top = ferret;
      for (let hop = 0; hop < 16; hop += 1) {
        const parent = (await ferrets.get(top as FerretId))?.parent;
        if (parent === undefined || parent === top) break;
        top = parent;
      }
      return (await store.recorded(top)) ?? true;
    } catch (error) {
      if (unreadable === 'throw') throw error;
      return true;
    }
  };

/** The part's service: facts from its store and Ferrets, the line left for the ferret's next message through Conversation. */
export function modeSwitchServiceFor(
  part: { readonly key: string; readonly name: string; readonly lines: ModeSwitchLines },
  store: ModeStore,
  ferrets: Pick<FerretsApi, 'get'>,
  now: () => string,
  conversation: () => ConversationApi | undefined,
  warn: (message: string) => void,
): ModeSwitchService {
  return new ModeSwitchService(
    {
      facts: async ferret => {
        const summary = await ferrets.get(ferret as FerretId);
        if (summary === undefined) return undefined;
        return { enabled: (await store.recorded(ferret)) ?? true, running: summary.state !== 'stopped' };
      },
      write: async (ferret, enabled, at) => await store.write(ferret, enabled, at),
      now,
      tell: async (ferret, line, at) => {
        const kept = await conversation()?.send(
          ferret as FerretId,
          { kind: 'agenda', delivery: 'with-next' },
          { message: line, sendId: carriedNoteId(`${part.key}-mode-${ferret}`, at) },
        );
        if (kept?.ok === false)
          warn(`${part.key} could not leave ${ferret} the line about its switch: ${kept.error.message}`);
        return kept?.ok === true;
      },
    },
    part.lines,
    part.name,
    false,
  );
}

const ferretParam = (call: CallContext): string => {
  const decoded = decodeParameter(call.params.get('ferretId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
  return decoded;
};

/** The two routes of one part's switch. A ferret touches only its own (a lead also its helpers'); the owner any. */
export function modeSwitchRoutes<const Key extends string>(
  key: Key,
  modes: ModeSwitchService,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
  changed: (ferret: string, enabled: boolean) => void = () => undefined,
  /** Said to a ferret that presses the part ON: set, only the owner turns it on (a ferret may still turn its own off). Topics holds back a right, so it sets it. */
  ownerTurnsOn?: string,
): Record<`GET /v1/ferrets/:ferretId/${Key}-mode` | `PATCH /v1/ferrets/:ferretId/${Key}-mode`, RouteHandler> {
  const mayTouch = (call: CallContext, target: string): void => {
    const caller = ferretOf(call);
    if (caller !== undefined && !ferrets.mayTouch(caller, target as FerretId))
      throw new ApiError(403, `a ferret may switch only its own ${key} mode (a lead also its helpers’)`, 'forbidden');
  };
  const isPersonCall = (call: CallContext): boolean =>
    isPerson(callerOf(call, call.request)) && !callerIsAgent(call.credential, call.actor);
  const failure = (error: unknown): never => {
    if (error instanceof ModeSwitchError) throw new ApiError(404, error.message, 'not-found');
    throw error;
  };
  const read: RouteHandler = async call => {
    const ferret = ferretParam(call);
    mayTouch(call, ferret);
    return jsonResponse(await modes.get(ferret).catch(failure));
  };
  const patch: RouteHandler = async call => {
    const ferret = ferretParam(call);
    mayTouch(call, ferret);
    const text = await call.request.text();
    const parsed = ModePatchSchema.safeParse(text === '' ? {} : JSON.parse(text));
    if (!parsed.success) throw new ApiError(400, 'say {"enabled": true} or {"enabled": false}', 'invalid');
    // Already on and asked for on is the same refusal: no special case, and the file is not touched.
    // ON is a PERSON's: a ferret, the Warden, a connector or an agent with no usable id all get the same 403 (only who is NOT a person is judged, never a ferret id alone).
    if (ownerTurnsOn !== undefined && parsed.data.enabled && !isPersonCall(call))
      throw new ApiError(403, ownerTurnsOn, 'forbidden');
    const outcome = await modes.set(ferret, parsed.data.enabled).catch(failure);
    changed(ferret, parsed.data.enabled);
    return jsonResponse({ ferret, enabled: parsed.data.enabled, ...outcome });
  };
  return {
    [`GET /v1/ferrets/:ferretId/${key}-mode`]: read,
    [`PATCH /v1/ferrets/:ferretId/${key}-mode`]: patch,
  } as never;
}
