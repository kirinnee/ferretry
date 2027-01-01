import type { FerretTurnAuthor, FerretTurns } from '@ferretry/core-ferrets/contract';
import {
  defaultSessionSendSettings,
  isDirectSend,
  paneMidTurn,
  routeSend,
  turnInstruction,
  type SendPaneObservation,
  type SendTarget,
} from '../contract/index.ts';
import { SessionSendError } from './lib/delivery/mounts/session-send.ts';

export interface TurnPayload {
  readonly typed: string;
  readonly path: 'direct' | 'turn-file';
  readonly turn?: number;
}

/** Today's numbered document and pointer policy, shared with prepared Tail typing. It never types a byte. */
export async function writeTurnDocument(deps: {
  readonly text: string;
  readonly by: FerretTurnAuthor | undefined;
  /** A letter that carries what a command printed, and nothing else: its pointer calls it an answer. */
  readonly printed: boolean;
  readonly turns: () => Promise<FerretTurns | undefined>;
  readonly target: () => Promise<SendTarget>;
  readonly pane: () => Promise<SendPaneObservation | undefined>;
}): Promise<TurnPayload> {
  const { text, by } = deps;
  const inline = { typed: text, path: 'direct' } as const;
  const turns = await deps.turns();
  if (turns?.write === undefined) return inline;
  const target = await deps.target();
  const pane = await deps.pane().catch(() => undefined);
  if (pane === undefined || routeSend(target, pane) !== 'idle' || paneMidTurn(target, pane)) return inline;
  // Authorship rides beside the document; the owner's words never acquire a peer's or Warden's banner.
  const written = await turns
    .write({ document: `${text}\n`, ...(by === undefined ? {} : { by }) })
    .catch(() => undefined);
  if (written === undefined)
    throw new SessionSendError(
      'failed',
      'the message could not be written for the agent to read, so nothing was typed. Try again',
    );
  return isDirectSend(target, text, defaultSessionSendSettings)
    ? { typed: text, path: 'direct', turn: written.turn }
    : { typed: turnInstruction(written.file, deps.printed), path: 'turn-file', turn: written.turn };
}
