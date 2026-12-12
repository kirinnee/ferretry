/** What the "Tools on this machine" page decides from one read of the machine (pure: no React, no clock). */
import { gapsOf, type HostToolRow, type HostToolsView, hasRequiredGap } from '../../../contract/index.ts';

export type HostToolsRead = { readonly kind: 'view'; readonly view: HostToolsView } | { readonly kind: 'unreadable' };

export type HostToolsPage =
  | { readonly kind: 'hide' }
  | {
      readonly kind: 'show';
      readonly outcome: 'required' | 'optional' | 'unreadable';
      readonly intro: string;
      readonly rows: readonly HostToolRow[];
    };

const COULD_NOT_READ = 'Couldn’t check which tools this machine has. That says nothing about any of them.';

/** Hidden when every tool that applies is here; otherwise the missing tools, the ones that stop a ferret first. */
export function hostToolsPage(read: HostToolsRead): HostToolsPage {
  if (read.kind === 'unreadable') return { kind: 'show', outcome: 'unreadable', intro: COULD_NOT_READ, rows: [] };
  const gaps = gapsOf(read.view);
  if (gaps.length === 0) return { kind: 'hide' };
  const rows = [...gaps].sort((a, b) => Number(b.needed === 'required') - Number(a.needed === 'required'));
  return hasRequiredGap(read.view)
    ? {
        kind: 'show',
        outcome: 'required',
        intro:
          'Ferretry uses tools already on this machine, and it cannot install them for you. Run each line in your own terminal, then check again.',
        rows,
      }
    : {
        kind: 'show',
        outcome: 'optional',
        intro: 'Everything needed is here. These tools are optional, and each only adds one feature.',
        rows,
      };
}
