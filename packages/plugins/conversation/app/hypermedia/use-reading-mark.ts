import { useAppHook, useViewPlace } from '@ferretry/app';
import { useSyncExternalStore } from 'react';
import { CONVERSATION_READING_MARK_HOOK, type ReadingMark, isConversationReadingMark } from '../../contract/index.ts';

const never = (): (() => void) => () => undefined;
const nothing = (): null => null;

/**
 * The words the reply voice has said, from the `conversation.reading-mark` hook Voice provides on this machine, or `null`: no
 * provider (Voice off, or two), no machine in view, or nothing being read. Read only; the caption crosses and nothing is kept.
 */
export function useReadingMark(): ReadingMark | null {
  const provided = useAppHook(useViewPlace()?.daemon, CONVERSATION_READING_MARK_HOOK);
  const hook = isConversationReadingMark(provided) ? provided : undefined;
  return useSyncExternalStore(hook?.subscribe ?? never, hook?.current ?? nothing, nothing);
}
