/** SAID ON THE SPEC AND ON THE DESIGN of one task: its spec was written on an older version of the design. It holds nothing up. */
import type { ReactNode } from 'react';
import type { DesignView } from '../../../contract/index.ts';

/** `null`: the spec stands on the design that counts, or there is nothing to compare. A page that left the design is said by its name in a link. */
export const olderDesignWords = (design: Pick<DesignView, 'specOnOlder' | 'pages'>): string | null => {
  const older = design.specOnOlder;
  if (older === undefined) return null;
  const names = older.pages.map(id => design.pages.find(page => page.id === id)?.title ?? id);
  return `The spec stands on design version ${older.version}. Changed since: ${names.join(', ')}.`;
};

export function OlderDesign({ design }: { readonly design: Pick<DesignView, 'specOnOlder' | 'pages'> }): ReactNode {
  const words = olderDesignWords(design);
  return words === null ? null : (
    <p className="fy-board-detail__quiet" data-spec-on-older={design.specOnOlder?.version}>
      {words}
    </p>
  );
}
