/**
 * SETTINGS › THIS DEVICE › CONNECTION › SLOW CONNECTION: the device's switch for the high performance mode, Auto, Always
 * on or Off. It is this browser's own and is never sent to a machine. Under it, one line says what Auto sees right now,
 * so a person who chose Auto can tell why the banner is there (or is not).
 */

import { Check } from 'lucide-react';
import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { cn } from '../../lib/class-names.ts';
import { onRevealSlowConnection } from './reveal.ts';
import { LINK_MODE_SETTING_LABEL, type LinkModeSetting, type LinkModeStore } from './link-mode-store.ts';

/** The three choices, in the order they are drawn. */
const SETTINGS: readonly LinkModeSetting[] = ['auto', 'on', 'off'];

const DESCRIPTION: Readonly<Record<LinkModeSetting, string>> = {
  auto: 'Saves data when this device’s link is slow or keeps dropping.',
  on: 'Always saves data: text first, voice on this phone.',
  off: 'Never saves data, however slow the link.',
};

/** What the toggle reads and writes. */
export type LinkModeToggleSource = Pick<
  LinkModeStore,
  'setting' | 'setSetting' | 'subscribeView' | 'linkMode' | 'detected'
>;

/** The one status line under the choices. */
const linkModeStatusLine = (setting: LinkModeSetting, detected: boolean): string => {
  if (setting === 'on') return 'Saving data, because you turned it on.';
  if (setting === 'off') return 'Not saving data, because you turned it off.';
  return detected ? 'Saving data now: this link looks slow.' : 'Not saving data now: this link looks fine.';
};

export function LinkModeToggle({ source }: { readonly source: LinkModeToggleSource }) {
  const name = useId();
  const view = useSyncExternalStore(
    source.subscribeView,
    () => `${source.setting()}|${String(source.detected())}`,
    () => 'auto|false',
  );
  const [setting, detected] = view.split('|') as [LinkModeSetting, string];
  const box = useRef<HTMLFieldSetElement>(null);
  // The banner's Change asked for this switch: bring it into view and put focus on the choice in force.
  useEffect(
    () =>
      onRevealSlowConnection(() => {
        const field = box.current;
        if (field === null) return;
        field.scrollIntoView?.({ block: 'center' });
        field.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
      }),
    [],
  );
  return (
    <fieldset ref={box} className="m-0 min-w-0 border-0 p-0" data-link-mode-toggle={setting}>
      <legend className="mb-1 text-ui font-semibold text-fg">Slow connection</legend>
      <div className="fy-cp">
        <div className="fy-cp__grid">
          {SETTINGS.map(choice => {
            const checked = choice === setting;
            return (
              <label
                key={choice}
                data-link-mode-option={choice}
                className={cn(
                  'flex min-h-[52px] min-w-0 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-control border px-control-x py-2 text-left transition-colors has-[:focus-visible]:outline-focus has-[:focus-visible]:outline-offset-focus',
                  checked ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface-2 text-fg',
                  !checked && 'hover:border-accent',
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={choice}
                  checked={checked}
                  onChange={() => source.setSetting(choice)}
                  className="sr-only"
                />
                <span className="flex w-full items-center gap-2 text-ui font-semibold">
                  {LINK_MODE_SETTING_LABEL[choice]}
                  {checked ? <Check size={14} className="ml-auto shrink-0" aria-hidden="true" /> : null}
                </span>
                <span className="text-meta leading-tight text-muted">{DESCRIPTION[choice]}</span>
              </label>
            );
          })}
        </div>
      </div>
      <p role="status" className="m-0 mt-1 text-meta leading-tight text-muted" data-link-mode-status="">
        {linkModeStatusLine(setting, detected === 'true')}
      </p>
    </fieldset>
  );
}
