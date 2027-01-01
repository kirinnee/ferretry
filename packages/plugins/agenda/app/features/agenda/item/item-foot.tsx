/** The row at the foot of a tab of an item: its count, its buttons. It stays in sight while the tab is read, and says how much of the text it covers. */
import { type HTMLAttributes, useRef } from 'react';
import { useFootOver } from '../../../hooks/use-foot-over.ts';

export function ItemFoot({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const row = useRef<HTMLDivElement>(null);
  useFootOver(row, true);
  return (
    <div {...rest} className={className === undefined ? 'fy-item__foot' : `fy-item__foot ${className}`} ref={row} />
  );
}
