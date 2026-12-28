/**
 * WHETHER THE CHAT'S FOOT HAS NO ROOM for a part of it that can fold away. The foot never shrinks (the messages over it do), so a foot higher than
 * the chat pushes its lower end, the message box's Send, under the edge of the screen: a phone with its keyboard up, long answers and a file in the
 * box. The part gives way then, and comes back as soon as there is room again.
 *
 * The part keeps its content while it is folded (`part` has no height, `content` inside it still does), so both states are measured by one sum and
 * it never swings between them.
 */
import { type RefObject, useLayoutEffect, useState } from 'react';

export const useFootFull = (content: RefObject<HTMLElement | null>, drawn: boolean): boolean => {
  const [full, setFull] = useState(false);
  useLayoutEffect(() => {
    const inner = content.current;
    const part = inner?.parentElement ?? null;
    const foot = inner?.closest<HTMLElement>('.fy-chat-input') ?? null;
    const chat = foot?.parentElement ?? null;
    if (!drawn || inner === null || part === null || foot === null || chat === null) return undefined;
    if (typeof ResizeObserver === 'undefined') return undefined;
    const measure = (): void => {
      // What stands beside the foot and does not give way (a search bar); the messages do.
      const beside = [...chat.children].reduce(
        (sum, each) =>
          each === foot || each.classList.contains('fy-chat-log') ? sum : sum + (each as HTMLElement).offsetHeight,
        0,
      );
      const whole = foot.offsetHeight - part.offsetHeight + inner.offsetHeight;
      setFull(whole > chat.clientHeight - beside);
    };
    measure();
    const watch = new ResizeObserver(measure);
    for (const each of [chat, foot, inner]) watch.observe(each);
    return () => watch.disconnect();
  }, [content, drawn]);
  return full;
};
