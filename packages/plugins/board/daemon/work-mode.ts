import { ferretOf } from '@ferretry/core-gate/contract';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ApiError, type CallContext, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import type { RouteHandler } from '@ferretry/kernel/manifest';
import {
  carriedNoteId,
  type ConversationApi,
  ModePatchSchema,
  ModeSwitchError,
  ModeSwitchService,
  WORK_SWITCH,
} from '@ferretry/plugin-conversation/contract';
import { parseBody } from './routes/http.ts';

/**
 * WORK MODE, PER FERRET: whether a ferret may make tasks of its own (docs/board.md). `GET` and `PATCH /v1/ferrets/:ferretId/work-mode`, the same switch
 * Agenda has, written once in Conversation's contract. ON unless somebody pressed it off; there is no machine switch. A ferret started with it off is not
 * given the work part of its instructions at all (Ferrets' launch). What it holds stays, its pull request still moves its task, and a password, a code
 * or an approval is never part of it.
 */

/** What the switch records, and that a switch which cannot be read counts as on. */
export interface WorkModeStore {
  recorded(ferret: string): Promise<boolean | undefined>;
  write(ferret: string, enabled: boolean, at: string): Promise<void>;
}

/** Whether work is on for a ferret. A helper follows its lead; a switch that cannot be read counts as on: a task too many loses nothing. */
export const workOnFor =
  (store: Pick<WorkModeStore, 'recorded'>, ferrets: Pick<FerretsApi, 'get'>) =>
  async (ferret: string): Promise<boolean> => {
    try {
      const lead = (await ferrets.get(ferret as FerretId))?.parent;
      return (await store.recorded(lead ?? ferret)) ?? true;
    } catch {
      return true;
    }
  };

export function workModeService(
  store: WorkModeStore,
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
          { message: line, sendId: carriedNoteId(`work-mode-${ferret}`, at) },
        );
        if (kept?.ok === false) warn(`work could not leave ${ferret} the line about its switch: ${kept.error.message}`);
        return kept?.ok === true;
      },
    },
    WORK_SWITCH,
    'Work mode',
  );
}

const ferretParam = (call: CallContext): string => {
  const decoded = decodeParameter(call.params.get('ferretId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
  return decoded;
};

/** The two routes of the switch. A ferret touches only its own (a lead also its helpers'); the owner any. */
export function workModeRoutes(
  modes: ModeSwitchService,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
  changed: (ferret: string, enabled: boolean) => void,
): Record<'GET /v1/ferrets/:ferretId/work-mode' | 'PATCH /v1/ferrets/:ferretId/work-mode', RouteHandler> {
  const mayTouch = (call: CallContext, target: string): void => {
    const caller = ferretOf(call);
    if (caller !== undefined && !ferrets.mayTouch(caller, target as FerretId))
      throw new ApiError(403, 'a ferret may switch only its own work mode (a lead also its helpers’)', 'forbidden');
  };
  const failure = (error: unknown): never => {
    if (error instanceof ModeSwitchError) throw new ApiError(404, error.message, 'not-found');
    throw error;
  };
  return {
    'GET /v1/ferrets/:ferretId/work-mode': async call => {
      const ferret = ferretParam(call);
      mayTouch(call, ferret);
      return jsonResponse(await modes.get(ferret).catch(failure));
    },
    'PATCH /v1/ferrets/:ferretId/work-mode': async call => {
      const ferret = ferretParam(call);
      mayTouch(call, ferret);
      const request = await parseBody(call, ModePatchSchema);
      const outcome = await modes.set(ferret, request.enabled).catch(failure);
      changed(ferret, request.enabled);
      return jsonResponse({ ferret, enabled: request.enabled, ...outcome });
    },
  };
}
