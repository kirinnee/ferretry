import { ICONS } from './icons.tsx';

/**
 * The sign of a plugin: ONE small tile for every place a plugin is named (Settings › Plugins, the review before a yes, a request
 * that names one). The tile carries the icon of the app's own set when the plugin has one, else the plugin's INITIALS. One
 * colour for all: a plugin has no colour of its own. It is hidden from a screen reader, because the name always stands beside it.
 */

/** Two words = the first letter of each; one word = its first letter; capitals. A name with nothing to read gives "?". */
export function initialsOf(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 0);
  const letters = words.slice(0, 2).map(word => Array.from(word)[0] ?? '');
  const text = letters.join('').toUpperCase();
  return text === '' ? '?' : text;
}

/** True when the app's icon set has a drawing of this name. */
export const hasIcon = (name: string): boolean => Object.hasOwn(ICONS, name);

export function PluginSign({
  name,
  icon,
  large = false,
}: {
  /** The plugin's name; its initials are drawn when there is no icon of ours for it. */
  readonly name: string;
  /** A name of the app's icon set; an unknown name or none draws the initials, never an empty tile. */
  readonly icon?: string | undefined;
  /** 48 px (the review before a yes, a plugin's own page) instead of 32 px (a row). */
  readonly large?: boolean;
}) {
  const Glyph = icon !== undefined && hasIcon(icon) ? ICONS[icon] : undefined;
  return (
    <span
      aria-hidden="true"
      data-plugin-sign={Glyph === undefined ? 'initials' : 'icon'}
      className={
        large
          ? 'inline-flex size-12 shrink-0 select-none items-center justify-center rounded-[13px] border border-border bg-surface-2 text-fg'
          : 'inline-flex size-8 shrink-0 select-none items-center justify-center rounded-[9px] border border-border bg-surface-2 text-fg'
      }
    >
      {Glyph === undefined ? (
        <span className={large ? 'text-[17px] font-bold leading-none' : 'text-[12px] font-bold leading-none'}>
          {initialsOf(name)}
        </span>
      ) : (
        <Glyph aria-hidden="true" focusable="false" size={large ? 25 : 17} strokeWidth={1.75} />
      )}
    </span>
  );
}
