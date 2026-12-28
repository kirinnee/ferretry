import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import {
  type ConversationApi,
  type ModeStore,
  modeOnFor,
  modeSwitchRoutes,
  modeSwitchServiceFor,
  WORK_SWITCH,
} from '@ferretry/plugin-conversation/contract';

/**
 * WORK MODE, PER FERRET: whether a ferret may make tasks of its own (docs/board.md). `GET` and `PATCH /v1/ferrets/:ferretId/work-mode`, the same switch
 * Agenda and Topics have, written once in Conversation's contract. ON unless somebody pressed it off; there is no machine switch. What it holds stays, its
 * pull request still moves its task, and a password, a code or an approval is never part of it.
 */
export type WorkModeStore = ModeStore;

/** Whether work is on for a ferret: a helper follows its lead, a switch that cannot be read counts as on. */
export const workOnFor = modeOnFor;

export const workModeService = (
  store: WorkModeStore,
  ferrets: Pick<FerretsApi, 'get'>,
  now: () => string,
  conversation: () => ConversationApi | undefined,
  warn: (message: string) => void,
) =>
  modeSwitchServiceFor({ key: 'work', name: 'Work mode', lines: WORK_SWITCH }, store, ferrets, now, conversation, warn);

export const workModeRoutes = (
  modes: ReturnType<typeof workModeService>,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
  changed?: (ferret: string, enabled: boolean) => void,
) => modeSwitchRoutes('work', modes, ferrets, changed);
