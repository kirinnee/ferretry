import { AudioLines, Scissors } from 'lucide-react';
import { readVoiceMessage, voiceMarkerLabel, type VoiceMarker } from '@ferretry/plugin-conversation/contract';
import type { ReactNode } from 'react';

/**
 * THE VOICE MARKERS, DRAWN QUIET (`conversation.row-body`). A person's spoken turn reaches the ferret as `(voice) <words>`,
 * with a `[cut after: "…"]` note in front when they cut a reply off. Those are typed parts, read by
 * Conversation's one grammar (`readVoiceMessage`), and the chat draws each as a small chip above the words — "Spoken",
 * "You cut in after: '…'" — never as the raw text the ferret was sent. A message that carries none comes back as the chat's
 * own words (`fallback`), untouched.
 */
function MarkerChip({ marker }: { readonly marker: VoiceMarker }) {
  const Icon = marker.kind === 'cut' ? Scissors : AudioLines;
  return (
    <span className="fy-voice-marker" data-voice-marker={marker.kind}>
      <Icon aria-hidden="true" size={12} />
      <span>{voiceMarkerLabel(marker)}</span>
    </span>
  );
}

export function VoiceMarkerBody({ text, fallback }: { readonly text: string; readonly fallback: ReactNode }) {
  const message = readVoiceMessage(text);
  if (message === null) return <>{fallback}</>;
  return (
    <>
      <span className="fy-voice-markers" data-voice-markers="">
        {message.markers.map(marker => (
          <MarkerChip key={marker.kind} marker={marker} />
        ))}
      </span>
      {message.words === '' ? null : <p>{message.words}</p>}
    </>
  );
}
