/** The one line of the closing page about tools that are not here. The tools page itself is `tools-model.ts`. */
import type { HostToolRow, HostToolsView } from '../../../contract/index.ts';

/** Where the closing line sends a person to get a tool: the tools list in Settings, which installs them. */
const WHERE_TO_FIX = 'Get them in Settings, Computer tools.';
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
