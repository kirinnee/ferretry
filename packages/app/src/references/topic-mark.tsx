/** THE MARK OF A TOPIC, the same one everywhere (natalie, 26 Dec 2026): its tab beside the chat, its rows, its tab in an item, a `#T12` in a text. */
import { Layers } from 'lucide-react';

/** 16 px in a list, 14 px in a tab and in a text; always the colour of the words beside it. */
export function TopicMark({ size = 14, inText = false }: { readonly size?: 14 | 16; readonly inText?: boolean }) {
  return (
    <Layers
      aria-hidden="true"
      className={inText ? 'mr-0.5 inline-block align-[-0.125em]' : 'shrink-0'}
      data-topic-mark=""
      size={size}
    />
  );
}
