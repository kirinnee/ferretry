/** What the "Tools on this machine" page decides from one read of the machine (pure: no React, no clock). */
import { gapsOf, type HostToolRow, type HostToolsView } from '../../../contract/index.ts';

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
  // Only a REQUIRED tool that is missing is a page: an optional gap is one line on the closing page (`optionalGapsLine`).
  // A required tool that could not be checked is shown too: nothing is passed over as fine that was not looked at.
  if (!read.view.tools.some(row => row.needed === 'required' && row.state !== 'present')) return { kind: 'hide' };
  const rows = [...gaps].sort((a, b) => Number(b.needed === 'required') - Number(a.needed === 'required'));
  return {
    kind: 'show',
    outcome: 'required',
    intro:
      'Ferretry uses tools already on this machine, and it cannot install them for you. Run each line in your own terminal, then check again.',
    rows,
  };
}

/** Where the closing line sends a person to see how to get a tool (the same rows, with their fix lines). */
const WHERE_TO_FIX = 'To see how to get them, run fy onboard --check on this machine.';
/** Where to look again for a tool that could not be checked (there is nothing to get until it is known to be missing). */
const LOOK_AGAIN = 'To look again, run fy onboard --check on this machine.';

/** What each tool is for, so the line says what is lost and not only a name. */
const PURPOSE: Readonly<Partial<Record<HostToolRow['id'], string>>> = {
  git: 'branches, worktrees and pull requests',
  chrome: 'browser pages',
  x11: 'a real sign-in window',
  cloudflared: 'the tunnel',
};

/**
 * The one line of the closing page about optional tools that are not here: what is missing, and what could not be checked (never said to
 * be fine). Nothing when every optional tool is here or the read gave nothing.
 */
export function optionalGapsLine(view: HostToolsView): string | undefined {
  const optional = view.tools.filter(row => row.needed === 'optional');
  const names = (state: 'missing' | 'unknown'): string =>
    optional
      .filter(row => row.state === state)
      .map(row => (PURPOSE[row.id] === undefined ? row.label : `${row.label} (${PURPOSE[row.id]})`))
      .join(', ');
  const missing = names('missing');
  const unknown = names('unknown');
  if (missing === '' && unknown === '') return undefined;
  const parts = [
    ...(missing === '' ? [] : [`Optional tools not on this machine: ${missing}. Each adds one feature.`]),
    ...(unknown === ''
      ? []
      : [
          missing === ''
            ? `Optional tools that could not be checked: ${unknown}.`
            : `Could not be checked: ${unknown}.`,
        ]),
    // How to get a tool is said only behind one that is MISSING; a tool that could not be checked is looked at again, never "installed".
    missing === '' ? LOOK_AGAIN : WHERE_TO_FIX,
  ];
  return parts.join(' ');
}
