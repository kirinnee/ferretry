import type { AskedCall } from '../questions/question-pick-model.ts';
import { readAskedQuestions } from './tool-extract.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** The transcript's question calls, oldest first: what names the card that IS a pane question (`pendingCardId`). */
export const askedCallsOf = (entries: readonly TranscriptEntry[]): readonly AskedCall[] =>
  entries.flatMap(entry =>
    (entry.tools ?? []).flatMap(call => {
      if (call.orphanResult === true) return [];
      const asked = readAskedQuestions(call.use, call.result);
      const first = asked?.[0];
      return first === undefined
        ? []
        : [{ callId: call.callId, firstQuestion: first.question, resolved: call.result !== undefined }];
    }),
  );
