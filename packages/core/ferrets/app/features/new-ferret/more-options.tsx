import { ChevronRight } from 'lucide-react';
import { FerretField } from './ferret-field.tsx';

const REMOTE_CONTROL_ID = 'fy-new-ferret-remote-control';
const REMOTE_CONTROL_REASON_ID = 'fy-new-ferret-remote-control-reason';
export const TITLE_FIELD_ID = 'fy-new-ferret-title';

export interface MoreOptionsProps {
  readonly title: string;
  readonly onTitleChange: (title: string) => void;
  /** Whether the box shows ticked: the person's tick, unless the runtime has no Remote Control. */
  readonly remoteControl: boolean;
  readonly onRemoteControlToggle: () => void;
  /** Why the box is off (Codex has no Remote Control), or nothing when it can be ticked. */
  readonly remoteControlReason: string | undefined;
}

/**
 * "More options", closed until opened: the two things few people change, a name for the ferret and Remote Control.
 * Both stay mounted while it is closed, so a value typed here survives closing it.
 */
export function MoreOptions({
  title,
  onTitleChange,
  remoteControl,
  onRemoteControlToggle,
  remoteControlReason,
}: MoreOptionsProps) {
  return (
    <details className="group" data-new-ferret-advanced="">
      <summary className="flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-1.5 text-ui font-medium text-fg-soft hover:text-fg sm:min-h-control [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="shrink-0 text-muted group-open:rotate-90" size={16} />
        More options
        <span className="text-meta font-normal text-muted group-open:hidden">name, Remote Control</span>
      </summary>
      <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2">
        <FerretField inputId={TITLE_FIELD_ID} label="Name" note="Empty: named from your first message.">
          <input
            className="kt-input w-full"
            id={TITLE_FIELD_ID}
            maxLength={120}
            onChange={event => onTitleChange(event.target.value)}
            value={title}
          />
        </FerretField>
        <div data-new-ferret-remote-control="">
          <span aria-hidden="true" className="mb-1.5 block text-ui font-semibold text-fg">
            Remote Control
          </span>
          <label
            className="flex min-h-[44px] items-center gap-sm text-ui text-fg sm:min-h-control"
            htmlFor={REMOTE_CONTROL_ID}
          >
            <input
              aria-describedby={REMOTE_CONTROL_REASON_ID}
              checked={remoteControl}
              className="h-4 w-4 shrink-0"
              disabled={remoteControlReason !== undefined}
              id={REMOTE_CONTROL_ID}
              onChange={onRemoteControlToggle}
              type="checkbox"
            />
            <span>Start with Remote Control on</span>
          </label>
          <p className="m-0 mt-1.5 text-meta leading-base text-muted" id={REMOTE_CONTROL_REASON_ID}>
            {remoteControlReason ??
              'Lets claude.ai/code and the Claude app drive this ferret. Off here, even if your Claude settings turn it on.'}
          </p>
        </div>
      </div>
    </details>
  );
}
