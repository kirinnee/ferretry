/**
 * The app's reader of finished `<voice>` lines: the pure rules live in `contract/voice-reader.ts` (the daemon runs the same ones
 * from V-3), and this binds them to Conversation's `<voice>` grammar, which a plugin contract may not import.
 */
import { isCutOnlyTurn, splitVoice } from '@ferretry/plugin-conversation/contract';
import { createReader, type LiveReader } from '../../../contract/index.ts';

export type { LiveReader, LiveRow, ReplyWords } from '../../../contract/index.ts';

/** A reader of the chat's rows that says which `<voice>` lines are new, which are progress, and what was left unsaid. */
export const createLiveReader = (): LiveReader =>
  createReader(
    (text, final) =>
      splitVoice(text, { final }).flatMap(piece => (piece.kind === 'voice' && !piece.open ? [piece.text] : [])),
    isCutOnlyTurn,
  );
