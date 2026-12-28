/**
 * WHAT THE INSTALLING PAGE SAYS in its heading, the line under it and the ferret (pure: no React, no clock, no IO). The rows themselves
 * (label, one word, "84 of 169 MB", the short reason) are the shared `InstallRows` of `@ferretry/app/ui`.
 */
import type { InstallRow } from '@ferretry/app/ui';

/** What the page says in the heading, the line under it and the ferret. */
export interface InstallingWords {
  readonly title: string;
  readonly line: string;
  readonly pose: 'think' | 'worried' | 'cheer';
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'] as const;

/** `what.plural` is the noun of the page ("coding agents", "tools"); with `byName` ONE program is named ("Installing Claude Code"). */
export function installingWords(
  rows: readonly InstallRow[],
  what: { readonly plural: string; readonly byName: boolean },
): InstallingWords {
  const failed = rows.filter(row => row.stage === 'failed').length;
  const running = rows.some(row => row.stage === 'waiting' || row.stage === 'installing' || row.stage === 'checking');
  // A failure is said once the others have run to their end: until then the page is still working.
  if (failed > 0 && !running) {
    const count = NUMBER_WORDS[failed] ?? String(failed);
    return {
      title: failed === 1 ? 'One did not install' : `${count} did not install`,
      line: failed === 1 ? 'You can try again, or go on without it.' : 'You can try again, or go on without them.',
      pose: 'worried',
    };
  }
  const [only] = rows;
  if (rows.length > 0 && rows.every(row => row.stage === 'done'))
    return {
      title:
        rows.length === 1 && what.byName && only !== undefined
          ? `${only.label} is installed`
          : `Your ${what.plural} are installed`,
      // Nothing under "Your coding agents are installed": the page goes on by itself.
      line: '',
      pose: 'cheer',
    };
  return {
    title:
      rows.length === 1 && what.byName && only !== undefined
        ? `Installing ${only.label}`
        : `Installing your ${what.plural}`,
    line: 'This can take a few minutes. You do not have to do anything.',
    pose: 'think',
  };
}
