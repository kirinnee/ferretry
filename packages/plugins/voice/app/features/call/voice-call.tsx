/**
 * THE CALL ITSELF, mounted by the machine's call host for as long as it is on, whatever page is open: the voice-mode
 * session (stream, microphone, speaker lock, barge-in, the reply voice), the phone's lock-screen controls, and the reading
 * of the ferret's replies, fed by Conversation's own headless reading of that ferret (`conversation.follow-ferret`).
 *
 * THE CHAT IS A VIEW. The session draws into one node it keeps for the whole call; while the ferret's chat is on screen
 * that node is put where the composer asks for it, and otherwise it is held off the page (its state is kept) and the call
 * bar is drawn instead.
 */
import { useAppHook, useKeepTab } from '@ferretry/app';
import {
  CONVERSATION_FOLLOW_FERRET_HOOK,
  CONVERSATION_PROVIDED_APP_HOOKS,
  type ConversationAboveComposerProps,
} from '@ferretry/plugin-conversation/contract';
import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { VoiceModeSession } from '../../components/voice-mode-panel.tsx';
import { useReadAloudController } from '../../hooks/use-read-aloud.ts';
import { useBackgroundVoice } from '../../lib/voice-mode/background.ts';
import { useVoiceMode } from '../../lib/voice-mode/voice-mode-store.ts';
import { CallBar } from './call-bar.tsx';
import type { CallBoard, LiveCall } from './call-board.ts';
import { SESSION_DEFAULTS, type SessionInjections } from './session-defaults.ts';
import { useCall, useCallName } from './use-call.ts';
import { useVoiceReading } from './voice-reading.tsx';

interface CallReaderProps {
  readonly board: CallBoard;
  readonly ferretId: string;
  readonly chat: ConversationAboveComposerProps;
}

function CallReader({ board, ferretId, chat }: CallReaderProps) {
  const handle = useVoiceReading(board.voiceMode, ferretId, chat);
  const { reading, stop } = handle;
  useEffect(() => board.setReading(ferretId, { stop: reading ? stop : null }), [board, ferretId, reading, stop]);
  return null;
}

const FERRET_GONE_SENTENCE = 'This ferret is gone, so the call ended.';

export interface VoiceCallProps {
  readonly board: CallBoard;
  readonly call: LiveCall;
  /** A suite's microphone, sound output and timers; the page uses the browser's. */
  readonly session?: Partial<SessionInjections>;
}

export function VoiceCall({ board, call, session }: VoiceCallProps) {
  const { ferretId, daemon, client } = call;
  const store = board.voiceMode;
  const state = useVoiceMode(store, ferretId);
  const view = useCall(board, b => b?.view(ferretId));
  const name = useCallName(board, ferretId);
  useBackgroundVoice(store, ferretId, name);
  // A call goes on in a hidden tab, and is fed by the chat's own streams.
  useKeepTab(true);
  // The name follows a rename for as long as the call is on.
  useEffect(() => board.followName(ferretId, client), [board, ferretId, client]);

  const provided = useAppHook(daemon, CONVERSATION_FOLLOW_FERRET_HOOK, 'conversation');
  const follow = CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_FOLLOW_FERRET_HOOK](provided)
    ? provided.follow
    : undefined;
  const [chat, setChat] = useState<ConversationAboveComposerProps | undefined>(undefined);
  const reader = useReadAloudController();
  useEffect(
    () =>
      follow?.(ferretId, setChat, () => {
        // Removed or no longer found: the call ends fully (stream and microphone), and says why.
        reader.stop('automatic');
        store.end(ferretId, FERRET_GONE_SENTENCE);
      }),
    [follow, ferretId, reader, store],
  );
  // Said at once, before the first reading lands, so the chat's own panel never reads the same replies beside the host.
  const reads = follow !== undefined;
  useLayoutEffect(() => {
    if (!reads) return undefined;
    board.setReading(ferretId, { stop: null });
    return () => board.setReading(ferretId, undefined);
  }, [board, ferretId, reads]);

  const [node] = useState(() => Object.assign(document.createElement('div'), { className: 'contents' }));
  const element = view?.element;
  useLayoutEffect(() => {
    if (element === undefined) return undefined;
    element.appendChild(node);
    return () => node.remove();
  }, [element, node]);

  return (
    <>
      {createPortal(
        <VoiceModeSession
          {...SESSION_DEFAULTS}
          {...session}
          client={client}
          ferretId={ferretId}
          machine={state.machine}
          player={state.player}
          session={state.session}
          store={store}
          turn={chat?.turn ?? view?.turn}
        />,
        node,
      )}
      {chat === undefined ? null : <CallReader board={board} chat={chat} ferretId={ferretId} />}
      {view === undefined ? <CallBar board={board} call={call} /> : null}
    </>
  );
}
