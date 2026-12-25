/**
 * THE REAL CHAT OVER A FACE'S HOLE (`panels['face-chat']`, slot `face.chat`, piece 7 lane B). The app lays this over the box the face
 * left (`<fy-part name="chat" ferret="3">`), outside the frame, so the face never sees a word of it. It is the ferret's
 * conversation ALONE, as the agenda's ask page draws it (`embedded`): box, voice, permission cards and pictures work as they
 * are. The app hands one prop, `ferret`, the REAL ferret id; the face only ever had its made-up number.
 */
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { ChatScreen } from '../chat/chat-screen.tsx';

function isFaceChatProps(props: unknown): props is { readonly ferret: string } {
  if (typeof props !== 'object' || props === null) return false;
  const ferret = (props as Record<string, unknown>).ferret;
  return typeof ferret === 'string' && ferret.trim() !== '';
}

export function FaceChatPanel(props: PanelProps): ReactNode {
  if (!isFaceChatProps(props)) return null;
  return <ChatScreen embedded params={{ ferret: props.ferret }} />;
}
