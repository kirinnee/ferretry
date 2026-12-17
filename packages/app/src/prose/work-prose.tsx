import { ProseView } from './prose-view.tsx';

/**
 * THE ONE PROSE RENDERER FOR WORK TEXT: an agenda item's body and tabs, a topic page's tabs, a task's brief, spec,
 * clarifications and progress. It is the shell's `ProseView`, so it is drawn by Conversation's Durian hypermedia — the
 * same grammar, the same proof before a link, the same click behaviour as the chat — and by the shell's Markdown while
 * that chunk loads or where it may not draw. There is no second grammar: a surface that shows Work text imports this
 * and nothing else.
 *
 * No door is lent here (docs/fy-render.md): a fence that needs one (`fy-render`, a chart, a diagram) stays code, never a
 * hole. The wrapper only fixes the box: it may shrink inside a flex row and breaks a long word, so a phone never scrolls
 * the page sideways, and the plain text drawn while the engine loads has the same box as the finished document.
 */
export function WorkProse({ text, className }: { readonly text: string; readonly className?: string }) {
  return <ProseView className={`fy-work-prose min-w-0 max-w-full break-words ${className ?? ''}`.trim()} text={text} />;
}
