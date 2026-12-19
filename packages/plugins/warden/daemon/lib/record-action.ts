import { type WardenAction, wardenActionActor } from './protocol.ts';
import { type WardenRuntimeState, WARDEN_HISTORY_LIMIT } from './state.ts';
import { recordWardenOutcome } from './daily.ts';
import { watchRevive } from './revive-watch.ts';

/** The durable row identity, shared by ledger writes and sweep replays. */
export const wardenActionKey = (action: WardenAction): string =>
  [action.at, action.sessionId, action.action, action.outcome, action.detail].join('|');

/** Append and count an Activity row. Only the mover’s durable automatic rows are deduplicated on replay. */
export function recordWardenAction(state: WardenRuntimeState, action: WardenAction): WardenRuntimeState {
  const moveReplay = action.by === 'warden' && action.actor === 'auto' && action.action === 'failover';
  if (moveReplay && state.actions?.some(known => wardenActionKey(known) === wardenActionKey(action))) return state;
  const record =
    action.reportPath === undefined
      ? undefined
      : state.investigations?.find(entry => entry.reportPath === action.reportPath);
  const investigator = action.investigator ?? record?.wardenName;
  // An investigation's act says what Jev did first, so the list never shows an LLM verdict without it.
  const jev = action.jev ?? record?.jev;
  const stamped: WardenAction = {
    ...action,
    actor: action.actor ?? wardenActionActor(action),
    ...(investigator === undefined ? {} : { investigator }),
    ...(jev === undefined ? {} : { jev }),
  };
  return watchRevive(
    recordWardenOutcome(
      { ...state, actions: [stamped, ...(state.actions ?? [])].slice(0, WARDEN_HISTORY_LIMIT) },
      stamped,
    ),
    stamped,
  );
}
