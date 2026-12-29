/**
 * THE LIST'S ⋯: one button beside Mine · All · Agents that holds what is the list's own but not worth a line of it —
 * "Show stopped" (a toggle with a check), "Needs you on top" (the device's own setting, a toggle too), and
 * one "Only <tag>" for each tag its ferrets carry (choosing the chosen one again lets go of it), and
 * "Restart outdated (N)" while any ferret is outdated (or a press is in flight). The ⋯ wears the outdated count as a
 * small badge, so the one thing a reader may need without having looked is findable. Last, and quiet: "What is left" (where the
 * machine has the Logins card), which opens Insights, where the same view stands at the top (the first page where there is no Insights).
 */
import { ContextMenu, type ContextMenuItem, type MenuAnchor, useInputModality } from '@ferretry/app/ui';
import { Ellipsis, Eye, Gauge, Pin, RotateCw, Tag } from 'lucide-react';
import { useRef, useState } from 'react';
import { restartButtonLabel } from './outdated-model.ts';
import type { RestartOutdated } from './restart-outdated.tsx';

/** What the ⋯ toggles: the device's two list switches, with how many stopped ferrets the first would add. */
export interface ListToggles {
  readonly showStopped: boolean;
  /** Stopped ferrets the kind chosen is hiding right now (0 while they are shown). */
  readonly hiddenStopped: number;
  readonly onShowStopped: (on: boolean) => void;
  readonly groupNeedsYou: boolean;
  readonly onGroupNeedsYou: (on: boolean) => void;
}

/** The tags the list can be held to: those on the ferrets it holds, and the one chosen. */
export interface ListTags {
  readonly offered: readonly { readonly tag: string; readonly count: number }[];
  readonly only: string | null;
  readonly onOnly: (tag: string | null) => void;
}

export function ListOptions({
  restart,
  toggles,
  tags,
  onOpen,
  onWhatIsLeft,
}: {
  readonly restart: RestartOutdated;
  readonly toggles: ListToggles;
  /** Absent, or with no tag on any ferret: no row. */
  readonly tags?: ListTags;
  /** The menu was opened: what only a read can say (the outdated marks) is asked for now. */
  readonly onOpen?: () => void;
  /** Go where "What is left" is shown: Insights, else the first page. Absent where Logins is off: no row. */
  readonly onWhatIsLeft?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const { touchAffected } = useInputModality();
  const outdated = restart.count;
  const items: ContextMenuItem[] = [
    {
      key: 'show-stopped',
      label: 'Show stopped',
      icon: <Eye aria-hidden="true" size={14} />,
      ...(toggles.hiddenStopped > 0 ? { detail: `(${toggles.hiddenStopped})` } : {}),
      checked: toggles.showStopped,
      onSelect: () => toggles.onShowStopped(!toggles.showStopped),
    },
    {
      key: 'group-needs-you',
      label: 'Needs you on top',
      icon: <Pin aria-hidden="true" size={14} />,
      checked: toggles.groupNeedsYou,
      onSelect: () => toggles.onGroupNeedsYou(!toggles.groupNeedsYou),
    },
    ...(tags?.offered ?? []).map(({ tag, count }, at) => ({
      key: `tag-${tag}`,
      label: `Only ${tag}`,
      icon: <Tag aria-hidden="true" size={14} />,
      detail: `(${count})`,
      checked: tags?.only === tag,
      onSelect: () => tags?.onOnly(tags.only === tag ? null : tag),
      ...(at === 0 ? { separatorBefore: true } : {}),
    })),
    ...(outdated === 0 && !restart.running
      ? []
      : [
          {
            key: 'restart-outdated',
            label: restart.running ? 'Restarting…' : restartButtonLabel(outdated),
            icon: <RotateCw aria-hidden="true" size={14} />,
            hint: 'Keeps each conversation. A busy ferret waits for its next idle moment.',
            disabled: restart.running,
            onSelect: restart.press,
            separatorBefore: true,
          },
        ]),
    ...(onWhatIsLeft === undefined
      ? []
      : [
          {
            key: 'what-is-left',
            label: 'What is left',
            icon: <Gauge aria-hidden="true" size={14} />,
            separatorBefore: true,
            onSelect: onWhatIsLeft,
          },
        ]),
  ];
  return (
    <>
      <button
        aria-expanded={anchor !== null}
        aria-haspopup="menu"
        aria-label={`Ferret list options${outdated > 0 ? `. ${outdated} outdated` : ''}`}
        className="fy-sbar__options"
        data-sbar-options=""
        onClick={() => {
          const rect = trigger.current?.getBoundingClientRect();
          setAnchor({ x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
          onOpen?.();
        }}
        ref={trigger}
        title={outdated > 0 ? `${outdated} outdated — open to restart` : 'List options'}
        type="button"
      >
        <Ellipsis aria-hidden="true" size={16} />
        {outdated > 0 ? (
          <span aria-hidden="true" className="fy-sbar__options-badge" data-sbar-options-badge="">
            {outdated > 99 ? '99+' : outdated}
          </span>
        ) : null}
      </button>
      <ContextMenu
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="Ferret list options"
        items={items}
        onClose={() => setAnchor(null)}
        open={anchor !== null}
        touch={touchAffected}
        triggerRef={trigger}
      />
    </>
  );
}
