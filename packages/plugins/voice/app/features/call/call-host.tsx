/**
 * THE CALL HOST: Voice's background view (`shell.background`), mounted by the shell once per paired machine outside every
 * page, so what it runs is not ended by moving through the app. It runs the page's one call when that call is on its
 * machine. When the host goes (the machine unpaired, voice not allowed on it any more), its call ends.
 */
import type { BackgroundViewProps } from '@ferretry/app';
import { useEffect } from 'react';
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
  if (live === undefined)
    return ended?.daemon === daemon ? <CallEndedBar board={board} call={ended} key={ended.ferretId} /> : null;
  if (live.daemon !== daemon) return null;
  return <VoiceCall board={board} call={live} key={live.ferretId} {...(session === undefined ? {} : { session })} />;
}

/** The host as the shell mounts it, over the page's board. */
export const callHostView =
  (board: CallBoard) =>
  ({ daemon }: BackgroundViewProps) => <CallHost board={board} daemon={daemon} />;
