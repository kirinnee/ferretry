/**
 * THE APP'S SIDE OF `fy setting` (`ui.settables`, `@ferretry/kernel/manifest`): how each declared setting of THIS DEVICE is
 * read, written and put back, over the store that owns it. A plugin gives its bindings under its app half's
 * `shell.settings` (`provideToShell`); the look's are here, because the shell owns the look and the Kernel only declares it.
 *
 * A binding acts on this browser alone. Whoever draws a control over one (the chat's setting card) writes ONLY on the
 * person's own press; nothing here checks who asks.
 *
 * It lives in the app and not in a plugin's contract: a contract another plugin imports is part of that plugin's own
 * contract hash (`scripts/gen/lib/hashes.ts`), and how a setting is stored is no business of a daemon.
 */
import type { SettableDecl } from '@ferretry/kernel/manifest';
import { useMemo, useRef, useSyncExternalStore } from 'react';
import { deviceControls } from '../compose/device-controls.ts';
import type { MotionPreference } from '../compose/controls.ts';
import { DEFAULT_LAYOUT } from '../layout/layout.ts';
import { daemonSettingsHref } from '../router/routes.ts';
import type { AppHookContext } from '../surfaces/app-hooks.ts';
import type { ShellRuntime } from './runtime.ts';
import type { TextScale, ThemeMode, ThemePreferenceStore } from '../theme/preferences.ts';
import { useOptionalShell } from './context.tsx';
import { layoutBindings, type SharedLayout } from './layout-setting-bindings.ts';
import { useOptionalDevice } from './device-context.tsx';
import { APPEARANCE_TAB } from './settings-tab.ts';

/** Values are the words `readSettingRequests` makes: `1.0`, `on`, `dark`. */
export interface SettingBinding {
  /** The value in force on this device. Pure and cheap: it is a store's snapshot. */
  readonly read: () => string;
  /** Sets it, as the person's own press. Throws an `Error` whose message is a sentence when it cannot. */
  readonly write: (value: string) => void;
  /**
   * Everything needed to put back exactly today's state, when that is more than the value (a key that was absent), and the
   * way back. Left out: the value itself, written again.
   */
  readonly mark?: () => string;
  readonly restore?: (mark: string) => void;
  /**
   * The value as the press that left `mark` saw it, when what `read` answers depends on something that can change after
   * the press (the screen's width): the box then still knows its own change, and Undo stays.
   */
  readonly readAt?: (mark: string) => string;
  /** Tells of every change of it, another tab's included. */
  readonly subscribe: (changed: () => void) => () => void;
  /** `false`: the browser refused to store it, so it holds only until a reload. */
  readonly kept?: () => boolean;
  /** Turns a name only this device can check into its value, or `undefined` when the device has none like it. */
  readonly resolve?: (name: string) => string | undefined;
  /** `false` while the device is still finding out what names it has: not found is then not yet an answer. */
  readonly ready?: () => boolean;
  /** How a value is called, when its words are not the declaration's (a voice's name for its id). */
  readonly label?: (value: string) => string;
  /** What a person must know BEFORE taking this value (a voice that sends the text away). */
  readonly warning?: (value: string) => string | undefined;
  /** Lets the person hear or see a value without setting it; `undefined` while it cannot be shown truly. */
  readonly preview?: () => SettingPreviewer | undefined;
  /**
   * A setting that can also be kept for EVERY device of the person (the layout), as a second act of its own: a write to the
   * machine, so it is async, can be refused, and has its own way back. Left out: the setting is this device's alone.
   */
  readonly everywhere?: SettingEverywhere;
}

export interface SettingEverywhere {
  /** `false` while the machine's own settings cannot be reached from here. */
  readonly available: () => boolean;
  /** Keeps `value` for every device, and takes this device's own choice away so it does not hide it. Answers what Undo needs. */
  readonly write: (value: string) => Promise<string>;
  /** Puts back what `write` changed, here and on the machine. Throws a sentence, and puts nothing back, when it was changed since. */
  readonly undo: (mark: string, value: string) => Promise<void>;
}

export interface SettingPreviewer {
  /** `Hear it`. */
  readonly label: string;
  /** Starts it and answers the way to stop it; `ended` is called when it is over by itself. */
  readonly play: (value: string, ended: () => void) => () => void;
}

/** What a half's `shell.settings` is: a factory per daemon, as an app hook is, answering a binding per declared name. */
export type SettingBindingsProvider = (context: AppHookContext) => Readonly<Record<string, SettingBinding>>;

/** One setting as the app has it here: `binding` is absent while the plugin that owns it is not running on this machine. */
export interface SettingHere {
  readonly decl: SettableDecl;
  /** The owning plugin's title, for "Voice is off". */
  readonly owner: string;
  /** The Settings page that holds it, on this machine's address. */
  readonly href?: string;
  readonly binding?: SettingBinding;
}

/** The package that declares the look; its own app half binds nothing. */
const LOOK_OWNER = 'kernel';

/** The look of this device: the names the Kernel's manifest declares under `look.`. */
export const lookBindings = (
  theme: Pick<ThemePreferenceStore, 'snapshot' | 'subscribe' | 'setMode' | 'setTextScale' | 'persisted'>,
  controls: Pick<
    ReturnType<typeof deviceControls>,
    'snapshot' | 'subscribe' | 'setDeviceControls' | 'persisted'
  > = deviceControls(),
): Readonly<Record<string, SettingBinding>> => ({
  'look.mode': {
    read: () => theme.snapshot().mode,
    write: value => void theme.setMode(value as ThemeMode),
    subscribe: theme.subscribe,
    kept: () => theme.persisted,
  },
  'look.text-size': {
    read: () => theme.snapshot().textScale,
    write: value => void theme.setTextScale(value as TextScale),
    subscribe: theme.subscribe,
    kept: () => theme.persisted,
  },
  'look.motion': {
    read: () => controls.snapshot().device.motion,
    write: value => void controls.setDeviceControls({ motion: value as MotionPreference }),
    subscribe: controls.subscribe,
    kept: () => controls.persisted,
  },
});

const noSubscription = (): (() => void) => () => undefined;

/** The machine's Layouts and config route, when both may be reached on `daemon`; `undefined` when either may not. */
function sharedLayoutOf(runtime: ShellRuntime, daemon: string): SharedLayout | undefined {
  const layouts = runtime.client(daemon, 'layouts');
  const kernel = runtime.client(daemon, 'kernel');
  if (layouts === undefined || kernel === undefined) return undefined;
  return {
    layouts,
    kernel,
    refresh: async () => {
      await runtime.layouts.refresh(daemon);
      return runtime.layouts.current(daemon)?.layout;
    },
  };
}

/**
 * Every setting declared by the plugins of this app, with its binding on `daemon`. Empty outside a shell. It draws again
 * when a plugin starts or stops being allowed there, so a binding appears once its plugin's client does.
 */
export function useSettingsHere(daemon: string | undefined): readonly SettingHere[] {
  const runtime = useOptionalShell()?.runtime;
  const theme = useOptionalDevice()?.theme;
  const shell = useOptionalShell();
  // What a layout key sits on and the width it is drawn at change while the bindings stay: they read both when asked.
  const live = useRef({ owner: shell?.owner, viewport: shell?.viewport ?? 'wide' });
  live.current = { owner: shell?.owner, viewport: shell?.viewport ?? 'wide' };
  const deviceLayouts = shell?.layouts;
  const look = useMemo(() => {
    if (theme === undefined) return {};
    const layout =
      deviceLayouts === undefined || runtime === undefined || daemon === undefined
        ? {}
        : layoutBindings({
            layouts: deviceLayouts,
            base: () => live.current.owner ?? DEFAULT_LAYOUT,
            viewport: () => live.current.viewport,
            shared: () => sharedLayoutOf(runtime, daemon),
          });
    return { ...lookBindings(theme), ...layout };
  }, [theme, deviceLayouts, runtime, daemon]);
  const declaring = runtime?.surfaces.filter(entry => (entry.manifest.ui?.settables ?? []).length > 0) ?? [];
  // Which of them may run there, as one string: a store snapshot must be equal while nothing changed.
  const running = (): string =>
    runtime === undefined || daemon === undefined
      ? ''
      : declaring.map(entry => (runtime.client(daemon, entry.id) === undefined ? '0' : '1')).join('');
  useSyncExternalStore(runtime?.subscribe ?? noSubscription, running, running);
  if (runtime === undefined || daemon === undefined) return [];
  return declaring.flatMap(entry => {
    const bindings = entry.id === LOOK_OWNER ? look : runtime.settingBindings(daemon, entry.id);
    return (entry.manifest.ui?.settables ?? []).map(decl => {
      const binding = bindings[decl.name];
      const page =
        entry.id === LOOK_OWNER ? [APPEARANCE_TAB] : decl.page === undefined ? [] : [entry.id, decl.page.tab];
      return {
        decl,
        owner: entry.manifest.title,
        ...(page.length === 0 ? {} : { href: daemonSettingsHref(daemon, ...page) }),
        ...(binding === undefined ? {} : { binding }),
      };
    });
  });
}
