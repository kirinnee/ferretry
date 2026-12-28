import { SegmentedChoice } from '../ui/segmented-choice.tsx';
import { diffView, useDiffView } from './diff-view.ts';

const LAYOUTS = [
  { value: 'split', label: 'Split' },
  { value: 'unified', label: 'Unified' },
] as const;

const FORMS = [
  { value: 'code', label: 'Code' },
  { value: 'drawn', label: 'Rendered' },
] as const;

/**
 * The choices over a diff, the same ones over every diff. Split or Unified is asked only where there is room for two halves: where there is
 * none it could change nothing. Code or Rendered likewise only where a file can be drawn, and the two about lines only where lines are shown.
 */
export function DiffViewBar({
  room,
  drawable = false,
  lines = true,
}: {
  readonly room: boolean;
  /** Something under this bar can be drawn: Markdown or a picture. */
  readonly drawable?: boolean;
  /** Lines of a diff stand under this bar. */
  readonly lines?: boolean;
}) {
  const { split, wrap, drawn } = useDiffView();
  return (
    <span className="flex flex-wrap items-center gap-sm text-meta text-muted" data-diff-bar="">
      {drawable ? (
        <SegmentedChoice
          label="How to show Markdown and pictures"
          layout="fit"
          onChange={value => diffView.set({ drawn: value === 'drawn' })}
          options={FORMS}
          size="sm"
          value={drawn ? 'drawn' : 'code'}
        />
      ) : null}
      {room && lines ? (
        <SegmentedChoice
          label="How to show changes"
          layout="fit"
          onChange={value => diffView.set({ split: value === 'split' })}
          options={LAYOUTS}
          size="sm"
          value={split ? 'split' : 'unified'}
        />
      ) : null}
      {lines ? (
        <label className="flex cursor-pointer items-center gap-1">
          <input
            checked={wrap}
            onChange={event => diffView.set({ wrap: event.currentTarget.checked })}
            type="checkbox"
          />
          Wrap lines
        </label>
      ) : null}
    </span>
  );
}
