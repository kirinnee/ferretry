/**
 * "TOOLS ON THIS MACHINE": ONE page, and only when a tool is missing. Ferretry runs on tmux, git, Chrome, Xvfb + x11vnc and
 * cloudflared that the machine already has; with all of them there is nothing to say, so the page skips itself (`not-needed`)
 * before anything is drawn. Otherwise it lists each missing tool in one sentence and the line that gets it, and nothing is installed.
 * The step is informational: it holds nothing back, so Next is the answer and "Check again" re-reads the machine after the person
 * ran a line in their own terminal. A failed read proves nothing about any tool, so it says "Couldn't check" and offers a retry.
 * The shell owns the frame (title, progress, Back / Next, Later).
 */
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Button } from '@ferretry/app/ui';
import type { HostToolRow, HostToolsView } from '../../../contract/index.ts';
import { type HostToolsRead, hostToolsPage } from './host-tools-model.ts';
import './host-tools-page.css';

export interface HostToolsPageProps {
  readonly step: StepHost | undefined;
  /** Reads the machine's tools (one call of the daemon's route). Rejects when the machine did not answer. */
  readonly read: () => Promise<HostToolsView>;
}

function ToolRow({ row }: { readonly row: HostToolRow }): ReactNode {
  return (
    <li className="fy-host-tools-row" data-tool={row.id} data-state={row.state} data-needed={row.needed}>
      <p className="fy-host-tools-line">{row.line}</p>
      {row.fix === undefined ? null : <p className="fy-host-tools-fix">{row.fix}</p>}
    </li>
  );
}

export function HostToolsPage({ step, read }: HostToolsPageProps): ReactNode {
  const [result, setResult] = useState<HostToolsRead | undefined>();
  const [looking, setLooking] = useState(true);
  // The read this page makes: the one it was given, replaced by a fresh one (a new identity) each time "Check again" is pressed.
  const [reader, setReader] = useState(() => read);

  useEffect(() => {
    let live = true;
    setLooking(true);
    const settled = (next: HostToolsRead): void => {
      if (!live) return;
      setResult(next);
      setLooking(false);
    };
    reader().then(
      view => settled({ kind: 'view', view }),
      () => settled({ kind: 'unreadable' }),
    );
    return () => {
      live = false;
    };
  }, [reader]);

  const page = result === undefined ? undefined : hostToolsPage(result);
  const decision = page?.kind;
  useEffect(() => {
    if (decision === 'hide') step?.skip('not-needed');
    else if (decision === 'show') step?.ready();
  }, [decision, step]);

  const again = useCallback(() => setReader(() => () => read()), [read]);
  if (page === undefined || page.kind === 'hide') return null;
  return (
    <div data-testid="host-tools-step" data-outcome={page.outcome} className="fy-host-tools">
      <p className="fy-host-tools-intro">{page.intro}</p>
      {page.rows.length === 0 ? null : (
        <ul className="fy-host-tools-list">
          {page.rows.map(row => (
            <ToolRow key={row.id} row={row} />
          ))}
        </ul>
      )}
      <div className="fy-host-tools-again">
        <Button size="sm" disabled={looking} onClick={again} data-host-tools-again="">
          Check again
        </Button>
      </div>
    </div>
  );
}
