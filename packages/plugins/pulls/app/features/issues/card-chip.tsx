import { useScreenHref } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';

const CHIP = 'mono inline-flex items-center rounded-control bg-surface-2 px-xs text-meta font-medium text-fg';

/**
 * "Task &F123": the board card made from an issue. With `onOpen` it is a link to the card's own screen; without it, plain
 * text, for a place that is already inside a link (a list row opens the issue page; a link inside a link is not allowed).
 */
export function CardChip({
  daemon,
  id,
  onOpen,
}: {
  readonly daemon: string;
  readonly id: string;
  readonly onOpen?: (to: string) => void;
}) {
  const hrefOf = useScreenHref();
  const to = onOpen === undefined ? undefined : hrefOf(daemon, 'board', 'task', { id });
  const words = `Task &${id}`;
  if (to === undefined || onOpen === undefined)
    return (
      <span className={CHIP} data-issue-card={id}>
        {words}
      </span>
    );
  return (
    <RouteLink className={`${CHIP} no-underline hover:underline`} onNavigate={onOpen} to={to}>
      <span data-issue-card={id}>{words}</span>
    </RouteLink>
  );
}
