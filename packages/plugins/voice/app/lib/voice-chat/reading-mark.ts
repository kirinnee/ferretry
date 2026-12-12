/**
 * THE WORDS SAID, AS THE PAGE SEES THEM. One small store holds where the reply voice is in the caption it is reading
 * (`{ text, charEnd }`), so a spoken line in the chat can draw the words already said at full strength and the rest dimmer. It is
 * Conversation's `conversation.reading-mark` app hook (`CONVERSATION_READING_MARK_HOOK`): Voice provides it, Conversation reads it,
 * and neither imports the other's code. It holds the caption's text only while it is being read, never a message or a row.
 */
import type { ConversationReadingMark, ReadingMark } from '@ferretry/plugin-conversation/contract';

export interface ReadingMarkStore extends ConversationReadingMark {
  /** The voice reached `charEnd` of `text`, or (`null`) stopped reading. A repeat of the same mark tells nobody. */
  readonly set: (mark: ReadingMark | null) => void;
}

export function createReadingMarkStore(): ReadingMarkStore {
  let mark: ReadingMark | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => mark,
    set: next => {
      if (next === null ? mark === null : mark !== null && mark.text === next.text && mark.charEnd === next.charEnd)
        return;
      mark = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** This page's one store: the reading controller feeds it and the hook gives it to Conversation. */
export const readingMark: ReadingMarkStore = createReadingMarkStore();
