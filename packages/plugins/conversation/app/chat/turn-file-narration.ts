/**
 * A weaker model answers the daemon's turn-file pointer by announcing that it will read the file ("I'll read the
 * turn file first."). The standing instruction (core-mailbox `turn-file.md`) says not to, and the chat adds this
 * narrow net for the models that ignore it: that one line is not drawn.
 *
 * PURE AND NARROW. It reads only the text: the caller decides it is the first assistant text after a pointer. A
 * line is narration only when it is short and says nothing but "I will read/open/check the turn/task/instructions
 * file" with an optional "first"/"now" — anything else (a plan, an answer, a different file) is shown.
 */

/** A longer line is not a bare announcement, whatever it starts with. */
const MAX_WORDS = 12;

const NARRATION =
  /^(?:(?:first|now|okay|ok|sure|right),?\s+)?(?:i['’]ll|i will|i['’]m going to|let me|i should|i need to)\s+(?:first\s+|now\s+)?(?:read|open|check|look at|take a look at|view)\s+(?:the\s+)?(?:turn|task|instructions?|queued(?: message)?|assigned task)\s+(?:file|document)(?:\s+(?:first|now|first of all))?\s*[.!:…]*$/iu;

/** Is `text` only the agent announcing that it will read the turn / task / instructions file? */
export const isTurnFileNarration = (text: string): boolean => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  if (flat === '' || flat.split(' ').length > MAX_WORDS) return false;
  return NARRATION.test(flat);
};

/** The path of a turn file or a queued-message file, as a tool call names it. */
const POINTER_FILE = /(?:\/turns\/turn-\d+|\/channel\/queued-[^\s"'\\]+)\.md/u;

/** Does this tool call (`Read({"file_path":"…/turns/turn-001.md"})`) only open the pointer's file? */
export const readsPointerFile = (callText: string): boolean => POINTER_FILE.test(callText);
