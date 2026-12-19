import type { MouseEvent } from 'react';
import { useAskBeforeLeaving } from '../compose/unsaved-guard.tsx';
import { useRouter } from '../router/router.tsx';

/** An in-app link: a plain click navigates in place; a modifier or middle click is the browser's (a new tab). */
export function Link({
  to,
  children,
  className,
  current,
  title,
  tabIndex,
}: {
  readonly to: string;
  readonly children: React.ReactNode;
  readonly className?: string;
  /** The page this link names is the one on screen (`aria-current="page"`). */
  readonly current?: boolean;
  /** The tooltip, for a link that draws an icon alone. */
  readonly title?: string;
  /** `-1` takes the link out of the Tab order (a roving-tabindex list keeps one stop and moves it with the arrow keys). */
  readonly tabIndex?: number;
}) {
  const router = useRouter();
  const leave = useAskBeforeLeaving();
  const onClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    leave(() => router.navigate(to));
  };
  return (
    <a
      href={to}
      onClick={onClick}
      className={className}
      title={title}
      tabIndex={tabIndex}
      aria-current={current === true ? 'page' : undefined}
    >
      {children}
    </a>
  );
}
