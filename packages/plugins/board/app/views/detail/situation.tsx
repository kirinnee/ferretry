import type { ReactNode } from 'react';
import type { ProseRenderer } from '../prose.tsx';

/** One part of a card's progress, drawn under its label. */
export interface ProgressPart {
  readonly key: string;
  readonly label: string;
  readonly text: string;
}

/** WHERE THE WORK STANDS: the task's own status (Now / Done so far / Next, the empty ones left out). It asks nothing here (#1552). */
export function Situation({
  progress,
  renderProse,
}: {
  readonly progress: readonly ProgressPart[];
  readonly renderProse: ProseRenderer;
}): ReactNode {
  return (
    <div className="fy-card__status" data-card-section="progress">
      {progress.map(part => (
        <div className="fy-card__status-part" data-progress-part={part.key} key={part.key}>
          <h4 className="fy-card__status-label">{part.label}</h4>
          {renderProse(part.text, 'ferret')}
        </div>
      ))}
    </div>
  );
}
