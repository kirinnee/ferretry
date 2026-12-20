import { type ReactNode, useEffect } from 'react';

/**
 * Draws `children` and, once it is on screen, tells `onReported` why it is standing where a view should have been. It is
 * how a host that REPLACED something (a plugin layout) finds out that one of its views could not be drawn, so it can put the
 * normal page back and say why. Without a listener it is only its children.
 */
export function Reported({
  reason,
  onReported,
  children,
}: {
  readonly reason: string;
  readonly onReported: ((reason: string) => void) | undefined;
  readonly children?: ReactNode;
}): ReactNode {
  useEffect(() => {
    onReported?.(reason);
  }, [reason, onReported]);
  return children ?? null;
}
