/**
 * THE CALL HOST: Voice's background view (`shell.background`), mounted by the shell once per paired machine outside every
 * page, so what it runs is not ended by moving through the app. It runs the page's one call when that call is on its
 * machine. When the host goes (the machine unpaired, voice not allowed on it any more), its call ends.
 */
import { type BackgroundViewProps, useHoldsPage } from '@ferretry/app';
import { useEffect } from 'react';
import { LiveVoiceSettingsProvider } from '../../hooks/use-live-voice-settings.ts';
import type { LiveVoiceSettingsStore } from '../../lib/voice-chat/live-settings.ts';
import { CallEndedBar } from './call-bar.tsx';
import type { CallBoard } from './call-board.ts';
import type { SessionInjections } from './session-defaults.ts';
import { useCall } from './use-call.ts';
import { VoiceCall } from './voice-call.tsx';

export interface CallHostProps {
  readonly board: CallBoard;
  readonly daemon: string;
  readonly session?: Partial<SessionInjections>;
}

export function CallHost({ board, daemon, session }: CallHostProps) {
  useEffect(() => board.hold(daemon), [board, daemon]);
  const live = useCall(board, b => b?.live());
  const ended = useCall(board, b => b?.ended());
  // A load would end the call, or take the words it left behind.
  useHoldsPage((live ?? ended)?.daemon === daemon);
  if (live === undefined)
    return ended?.daemon === daemon ? <CallEndedBar board={board} call={ended} key={ended.ferretId} /> : null;
  if (live.daemon !== daemon) return null;
  return <VoiceCall board={board} call={live} key={live.ferretId} {...(session === undefined ? {} : { session })} />;
}

/**
 * The host as the shell mounts it, over the page's board AND the page's one voice-settings store. The shell mounts this view
 * outside every surface, so nothing above it provides the store: without it the call, its lock mark and its reading all read the
 * defaults (the lock off), and a level chosen in the mark's menu is written nowhere.
 */
export const callHostView =
  (board: CallBoard, liveVoice: LiveVoiceSettingsStore, session?: Partial<SessionInjections>) =>
  ({ daemon }: BackgroundViewProps) => (
    <LiveVoiceSettingsProvider store={liveVoice}>
      <CallHost board={board} daemon={daemon} {...(session === undefined ? {} : { session })} />
    </LiveVoiceSettingsProvider>
  );
