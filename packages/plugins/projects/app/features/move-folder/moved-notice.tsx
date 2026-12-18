import { browserClipboardWriter, type ClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { MoveProjectAnswer } from '../../../contract/index.ts';
import { movedNote } from './moved-note.ts';

/** A move's reports keep prose readable, paths wrappable and commands independently copyable. */
export function MovedNotice({
  answer,
  write = browserClipboardWriter(),
}: {
  readonly answer: MoveProjectAnswer;
  readonly write?: ClipboardWriter;
}) {
  const note = movedNote(answer);
  if (note === undefined) return null;
  return (
    <section className="kt-panel grid min-w-0 gap-panel p-panel text-ui text-muted" role="status" data-moved-note="">
      <p className="m-0">{note}</p>
      {answer.worktrees?.reports === undefined ? null : (
        <ul className="m-0 grid min-w-0 list-none gap-panel p-0">
          {answer.worktrees.reports.map(report => (
            <li key={report.path} className="grid min-w-0 gap-xs">
              <code className="block min-w-0 font-mono text-cell [overflow-wrap:anywhere]" data-moved-path="">
                {report.path}
              </code>
              {'reason' in report ? (
                <p className="m-0">{report.reason}</p>
              ) : (
                <div className="grid min-w-0 gap-xs">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-xs">
                    <span className="text-meta">Repair command</span>
                    <CopyButton
                      text={report.command}
                      label={`Copy repair command for ${report.path}`}
                      write={write}
                      touch
                    />
                  </div>
                  {/* biome-ignore lint/a11y/useSemanticElements: pre preserves command whitespace; the named region identifies its keyboard-scrollable viewport. */}
                  <pre
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: the command scroll box needs a tab stop for native ArrowRight scrolling.
                    tabIndex={0}
                    role="region"
                    aria-label={`Repair command for ${report.path}`}
                    className="m-0 min-w-0 overflow-x-auto rounded-control bg-code-bg p-panel font-mono text-cell text-code-fg focus-visible:outline-focus focus-visible:outline-offset-focus"
                  >
                    <code>{report.command}</code>
                  </pre>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
