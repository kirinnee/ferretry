/** THE MARK OF A TOPIC, the same one everywhere (natalie, 26 Dec 2026): its tab beside the chat, its rows, its tab in an item. In a text `ReferenceLink` draws it, as every kind's. */
import { Layers } from 'lucide-react';

/** 16 px in a list, 14 px in a tab; always the colour of the words beside it. */
export function TopicMark({ size = 14 }: { readonly size?: 14 | 16 }) {
  return <Layers aria-hidden="true" className="shrink-0" data-topic-mark="" size={size} />;
}
