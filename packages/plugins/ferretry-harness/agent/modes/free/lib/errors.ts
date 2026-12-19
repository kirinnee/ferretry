// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (ModelError.rejects_transcript_edit, UNPAIRED) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; the provider adapter has already named the failure (`bad-request`, `context-length`), so this only decides whether a bad request is the model's own edit, from the plain sentence the adapter gives.

const UNPAIRED =
  /`tool_use` ids were found without `tool_result` blocks|No tool output found for function call|No tool call found for function call output|must be followed by tool messages responding to each|number of function response parts|not the same number of function calls and responses/i;

/**
 * Whether a refused request is blaming the (edited) history itself, not the tools, the key or the model settings. A 400 is: the
 * edit is the only thing that changed. A 422 is only when its sentence names a message's content (a content-schema diagnostic).
 */
export function rejectsTranscriptEdit(status: number | undefined, sentence: string): boolean {
  if (status === undefined || status === 400) return true;
  if (status === 422) {
    return (
      (/\b(?:messages|input)(?:\[\d+\]|\.\d+)\.content\b/i.test(sentence) &&
        /\b(?:missing field|invalid type|unknown variant|unknown field)\b/i.test(sentence)) ||
      UNPAIRED.test(sentence)
    );
  }
  return false;
}
