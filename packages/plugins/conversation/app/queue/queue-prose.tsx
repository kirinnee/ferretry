import { OwnText } from '../hypermedia/own-text.tsx';

/**
 * A QUEUED MESSAGE'S WORDS, as they will stand in the chat: drawn as Durian Markdown where they hold a mark of it, else the letters they are. One
 * ferret's panel inherits the chat's door for an `fy-render` block (`ReferenceSurface.fences`); All queues lends none, so it has the page's: a
 * diagram, a chart and an inline picture.
 */
export function QueueProse({ text }: { readonly text: string }) {
  return <OwnText body={text} door="surface" />;
}
