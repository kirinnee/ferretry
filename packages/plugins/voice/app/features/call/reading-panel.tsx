/**
 * "Read replies aloud" (`conversation.above-composer`): the chat hands the rows, whose turn it is, what the ferret waits
 * on and the send ledger's ids. It draws the "Reading the reply" chip only while a reading is going on, and the grey bubbles
 * of what the machine hears while the person talks. While the page's call host reads this ferret (a call is on), the
 * reading is the host's alone, so it goes on when the person leaves this chat; the panel then only draws.
 */
import type { ConversationAboveComposerProps } from '@ferretry/plugin-conversation/contract';
import { AutoReadChip } from '../../components/auto-read-chip.tsx';
import { LiveDraftBubbles } from '../../components/live-draft.tsx';
import { useVoiceMode } from '../../lib/voice-mode/voice-mode-store.ts';
import type { CallBoard } from './call-board.ts';
import { useOneReader } from './one-reader.ts';
import { useCall } from './use-call.ts';
import { useVoiceReading } from './voice-reading.tsx';

type ReadingProps = ConversationAboveComposerProps & { readonly subject: string; readonly board: CallBoard };

function PageReading({ board, subject, ...chat }: ReadingProps) {
  const handle = useVoiceReading(board.voiceMode, subject, chat);
  const { active } = useVoiceMode(board.voiceMode, subject);
  return <AutoReadChip inCall={active} onStop={handle.stop} reading={handle.reading} />;
}

export function ReadingPanel(props: ReadingProps) {
  const { board, subject, rows, sends } = props;
  const hosted = useCall(board, b => b?.reading(subject));
  const live = useCall(board, b => b?.live()?.ferretId);
  const { drafts = [] } = useVoiceMode(board.voiceMode, subject);
  // Two chats of one ferret can be mounted (a chat under an opened agenda item and the item's own message box): the first one
  // mounted reads and draws the chip; the others read nothing and draw no control that would fight it.
  const reader = useOneReader(subject);
  return (
    <>
      {!reader ? null : hosted !== undefined ? (
        <AutoReadChip inCall onStop={() => hosted.stop?.()} reading={hosted.stop !== null} />
      ) : live !== undefined && live !== subject ? null : (
        // Another ferret is on the call: its voice is the one heard, so nothing of this chat is read on its own.
        <PageReading {...props} />
      )}
      {/* What the machine hears while the person talks: grey, at the bottom of the chat, until the real message lands. */}
      <LiveDraftBubbles drafts={drafts} rows={rows} sends={sends} />
    </>
  );
}
