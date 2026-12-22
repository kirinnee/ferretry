/**
 * THE WHERE-IT-WORKS CONTROL, the same for a project and for a folder: one button drawn as the form's own select box (so it
 * is as tall, as wide and as quiet as Runtime, Model and Mode beside it), showing a name and, muted on the same line, what
 * tells two like-named ones apart. Under it sits one line of plain links (`WHERE_LINK`): the other way of choosing, and for a
 * project its GitHub link.
 */
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

/** A plain link in the line under the control: a 44px target where a finger presses it, one text line where a mouse does. */
export const WHERE_LINK =
  'min-h-[var(--target-floor)] whitespace-nowrap text-meta font-medium leading-base text-muted underline hover:text-fg';

/**
 * The room round the line of links under a control, which follows the LINK'S OWN touch floor and not the width: a 44px target
 * (a finger) is pulled up and in by 12px so the fields keep one visible gap; with no floor (a mouse) the line is one text line
 * with the 6px a text line gets. Same visible gap at 390 touch, 390 mouse and 1280. (floor 44px: -12px / 0, floor 0: 0 / 6px.)
 */
export const LINK_GAP = 'mb-[calc(var(--target-floor)*-0.27)] mt-[calc(6px_-_var(--target-floor)*0.136)]';

export interface WhereControlProps {
  readonly id: string;
  readonly open: boolean;
  readonly onPress: () => void;
  /** The project's or the folder's name; absent while nothing is chosen. */
  readonly name: string | undefined;
  /** What tells like-named ones apart: the repository line, or the folder above it. */
  readonly detail: string | undefined;
  readonly placeholder: string;
  /** The full path, for the tooltip. */
  readonly path: string;
  readonly links: ReactNode;
  readonly marks: Readonly<Record<`data-${string}`, string>>;
}

export function WhereControl({ id, open, onPress, name, detail, placeholder, path, links, marks }: WhereControlProps) {
  return (
    <>
      <button
        {...marks}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="kt-input fy-sb__trigger"
        id={id}
        onClick={onPress}
        title={path === '' ? undefined : path}
        type="button"
      >
        {name === undefined ? (
          <span className="fy-sb__value" data-placeholder="">
            {placeholder}
          </span>
        ) : (
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="max-w-full shrink-0 truncate">{name}</span>
            {detail === undefined ? null : <span className="min-w-0 truncate text-meta text-muted">{detail}</span>}
          </span>
        )}
        <ChevronDown aria-hidden="true" className="fy-sb__chev" size={16} />
      </button>
      <div className={`flex flex-wrap items-center gap-x-4 ${LINK_GAP}`}>{links}</div>
    </>
  );
}
