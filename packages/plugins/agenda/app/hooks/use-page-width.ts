/**
 * HOW WIDE THE AGENDA IS: as wide as the owner chose the conversation (Settings › Appearance › Conversation width), for an open item, Answer quickly and
 * the Inbox alike. It is written on the page's outermost box; the measures are the chat's own (`page-width.css`).
 */
import { useDeviceControls } from '@ferretry/app';
import '../components/page-width.css';

export const usePageWidth = (): { readonly 'data-page-width': string } => ({
  'data-page-width': useDeviceControls().device.chatWidth,
});
