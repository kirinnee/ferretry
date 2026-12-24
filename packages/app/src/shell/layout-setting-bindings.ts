/**
 * THE APP'S SIDE OF `layout.menu` AND `layout.density` (declared by the Kernel, `plugin.ts`): the menu's place and the room
 * between rows, on THIS device, at THIS screen width.
 *
 * - **The key in force at this width.** A phone has keys of its own (`phone.nav.side`, `phone.density`) that beat the wide ones
 *   (`nav.side`, `density`), so a word written to the wide key on a phone would change nothing. The binding reads and writes
 *   the key the screen it stands on really follows.
 * - **Undo removes a key that was not there.** A device that follows the machine's layout holds no key at all; putting back
 *   "left" would leave an override that was never there (`DeviceLayoutStore.restore`).
 * - **"On all my devices"** is the person's own act, through today's route (`PATCH /v1/layouts/current`, what `fy layout set`
 *   does) and the same key. This device's own key would hide the change, so the same press takes it away; Undo puts both back,
 *   the machine's key exactly as it was (an edit of `layout.yaml` through the person's config route, because the PATCH can set
 *   a key and never remove one), and refuses when another device changed it since.
 *
 * - **A wide press leaves the phones as they are.** Neither built-in layout has a phone part, so a phone with no key of its own
 *   follows the wide key. A press at a wide width therefore writes the phone's key beside it, with the value a phone shows
 *   today, unless the phone already has its own; Undo takes both away. (A press at a phone width never touches the wide key.)
 *
 * Nothing here checks who asks. Whoever draws a control over it (the chat's setting card) calls it ONLY on the person's press.
 */
import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import type { ShellPluginClient } from '../client/daemon-client.ts';
import type { DeviceLayoutStore } from '../layout/device-layout.ts';
import { applyOverrides, type Layout, resolveLayout, type Viewport } from '../layout/layout.ts';
import { APP_STORAGE } from '../storage/names.ts';
import type { SettingBinding } from './setting-bindings.ts';

/** One layout setting: the key it is at each width, and how its words map to the layout's. */
interface Spec {
  readonly keys: { readonly wide: string; readonly phone: string };
  /** The setting's word as the layout writes it. */
  readonly toLayout: (value: string) => string;
  /** What a layout holds at a width, as the setting's word. */
  readonly valueOf: (layout: Layout, viewport: Viewport) => string;
  /** Whether the layout's own phone part already names this setting. */
  readonly phoneOwn: (layout: Layout) => boolean;
}

const SPECS: Readonly<Record<string, Spec>> = {
  'layout.menu': {
    keys: { wide: 'nav.side', phone: 'phone.nav.side' },
    toLayout: value => (value === 'side' ? 'left' : value),
    valueOf: (layout, viewport) => (resolveLayout(layout, viewport).nav.side === 'bottom' ? 'bottom' : 'side'),
    phoneOwn: layout => layout.phone?.nav?.side !== undefined,
  },
  'layout.density': {
    keys: { wide: 'density', phone: 'phone.density' },
    toLayout: value => value,
    valueOf: (layout, viewport) => resolveLayout(layout, viewport).density,
    phoneOwn: layout => layout.phone?.density !== undefined,
  },
};

const KEYS: ReadonlySet<string> = new Set(Object.values(SPECS).flatMap(spec => [spec.keys.wide, spec.keys.phone]));
const viewportOf = (path: string): Viewport => (path.startsWith('phone.') ? 'phone' : 'wide');

/** How the machine's own layout is reached, for "On all my devices"; `undefined` while Layouts or the config route is not allowed there. */
export interface SharedLayout {
  readonly layouts: ShellPluginClient;
  readonly kernel: ShellPluginClient;
  /** Reads the machine's layout again, so this device has heard before the press is over; answers it. */
  readonly refresh: () => Promise<Layout | undefined>;
}

export interface LayoutPorts {
  readonly layouts: Pick<
    DeviceLayoutStore,
    'snapshot' | 'subscribe' | 'set' | 'restore' | 'valueAt' | 'adopt' | 'persisted'
  >;
  /** The layout this device's own keys sit on: the machine's, or the built-in one. */
  readonly base: () => Layout;
  /** The width the app is drawn at now. */
  readonly viewport: () => Viewport;
  readonly shared?: () => SharedLayout | undefined;
}

const LAYOUT_FILE = 'layout.yaml';

/** The phone's key a wide press wrote beside the wide one, so the phones stay as they were. */
interface Beside {
  readonly path: string;
  /** What this device held for it before (`null`: nothing). */
  readonly device: string | null;
  /** The value written, in the layout's words. */
  readonly value: string;
  /** What `layout.yaml` held for it before (`null`: no such key). Only an "all my devices" press has one. */
  readonly shared?: string | null;
}

interface Mark {
  readonly path: string;
  /** What this device held for the key before (`null`: nothing, it followed the machine's). */
  readonly device: string | null;
  /** What `layout.yaml` held for it before (`null`: no such key). Only an "all my devices" press has one. */
  readonly shared?: string | null;
  readonly beside?: Beside;
}

const markOf = (text: string): Mark => {
  const parsed: unknown = JSON.parse(text);
  const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const { path, device, shared, beside } = record;
  if (typeof path !== 'string' || !KEYS.has(path)) throw new Error('this device cannot tell what it was');
  const next = isRecord(beside) ? beside : undefined;
  if (next !== undefined && (typeof next.path !== 'string' || !KEYS.has(next.path) || typeof next.value !== 'string'))
    throw new Error('this device cannot tell what it was');
  return {
    path,
    device: typeof device === 'string' ? device : null,
    ...(shared === undefined ? {} : { shared: typeof shared === 'string' ? shared : null }),
    ...(next === undefined
      ? {}
      : {
          beside: {
            path: next.path as string,
            device: typeof next.device === 'string' ? next.device : null,
            value: next.value as string,
            ...(next.shared === undefined ? {} : { shared: typeof next.shared === 'string' ? next.shared : null }),
          },
        }),
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `layout.yaml` as the machine holds it, with the revision a write must name. */
async function readLayoutFile(kernel: ShellPluginClient): Promise<{ readonly text: string; readonly etag: string }> {
  const answer = (await kernel.call('GET /v1/config/file', { query: { path: LAYOUT_FILE } })) as {
    readonly text?: unknown;
    readonly etag?: unknown;
  } | null;
  if (answer === null || typeof answer.etag !== 'string' || answer.etag === '')
    throw new Error('The machine’s layout file could not be read, so nothing was changed.');
  return { text: typeof answer.text === 'string' ? answer.text : '', etag: answer.etag };
}

const fileValue = (text: string): Record<string, unknown> => {
  const read = readConfigText(text);
  if (!read.ok) throw new Error('The machine’s layout file does not parse, so nothing was changed.');
  return isRecord(read.read.value) ? read.read.value : {};
};

/** @public docs/chat-settings.md: What `layout.yaml` holds for one override key (`nav.side` is `overrides: { nav: { side } }`), or `undefined`. */
export function overrideIn(text: string, path: string): string | undefined {
  let cursor: unknown = fileValue(text).overrides;
  for (const key of path.split('.')) cursor = isRecord(cursor) ? cursor[key] : undefined;
  return typeof cursor === 'string' ? cursor : undefined;
}

/** @public docs/chat-settings.md: The text of `layout.yaml` with one override key set, or removed (`undefined`) with every other key and comment as it was. */
export function withOverride(text: string, path: string, value: string | undefined): string {
  const now = fileValue(text);
  const target = structuredClone(now);
  const keys = ['overrides', ...path.split('.')];
  const trail: Record<string, unknown>[] = [target];
  let cursor = target;
  for (const key of keys.slice(0, -1)) {
    if (!isRecord(cursor[key])) {
      if (value === undefined) return text;
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
    trail.push(cursor);
  }
  const last = keys[keys.length - 1] as string;
  if (value === undefined) delete cursor[last];
  else cursor[last] = value;
  // What this left empty goes too (`nav: {}`, `overrides: {}`), deepest first.
  for (let depth = keys.length - 1; depth > 0; depth -= 1) {
    const emptied = trail[depth];
    if (emptied !== undefined && Object.keys(emptied).length === 0)
      delete (trail[depth - 1] as Record<string, unknown>)[keys[depth - 1] as string];
  }
  return editConfigText(text, target, now, undefined);
}

async function writeLayoutFile(
  kernel: ShellPluginClient,
  file: { readonly text: string; readonly etag: string },
  text: string,
): Promise<void> {
  const answer = (await kernel.call('PUT /v1/config/file', {
    body: { path: LAYOUT_FILE, text, etag: file.etag },
  })) as { readonly outcome?: unknown } | null;
  if (answer?.outcome === 'pending') throw new Error('The machine is holding that change until you confirm it.');
}

/** The bindings of the two layout settings, over this device's own store and the layout it sits on. */
export function layoutBindings(ports: LayoutPorts): Readonly<Record<string, SettingBinding>> {
  const { layouts } = ports;
  const inForce = (): Layout => applyOverrides(ports.base(), layouts.snapshot()) ?? ports.base();
  const subscribe = (changed: () => void): (() => void) => {
    // Another tab may have written while nobody listened here. After a refused write this page holds the only copy.
    if (layouts.persisted) layouts.adopt();
    const stop = layouts.subscribe(changed);
    const target = typeof window === 'undefined' ? undefined : window;
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === APP_STORAGE.layout) layouts.adopt();
    };
    target?.addEventListener('storage', onStorage);
    return () => {
      stop();
      target?.removeEventListener('storage', onStorage);
    };
  };

  const bound = (spec: Spec): SettingBinding => {
    const pathNow = (): string => spec.keys[ports.viewport()];
    const need = (): SharedLayout => {
      const shared = ports.shared?.();
      if (shared === undefined) throw new Error('This machine’s layout cannot be reached, so nothing was changed.');
      return shared;
    };
    /** What a phone shows in `layout`, in the layout's words: the value a wide press keeps the phones at. */
    const phoneWord = (layout: Layout): string => spec.toLayout(spec.valueOf(layout, 'phone'));
    /** The phone's key a press on THIS device writes beside a wide one, or `undefined` when the phone already has its own. */
    const besideHere = (): { readonly path: string; readonly value: string } | undefined =>
      ports.viewport() !== 'wide' || layouts.valueAt(spec.keys.phone) !== undefined || spec.phoneOwn(ports.base())
        ? undefined
        : { path: spec.keys.phone, value: phoneWord(inForce()) };
    return {
      read: () => spec.valueOf(inForce(), ports.viewport()),
      write: value => {
        const beside = besideHere();
        const refused = layouts.set(ports.base(), pathNow(), spec.toLayout(value));
        if (refused !== undefined) throw new Error(refused);
        if (beside === undefined) return;
        const phoneRefused = layouts.set(ports.base(), beside.path, beside.value);
        if (phoneRefused !== undefined) {
          layouts.restore(beside.path, undefined);
          throw new Error(phoneRefused);
        }
      },
      mark: () => {
        const beside = besideHere();
        return JSON.stringify({
          path: pathNow(),
          device: layouts.valueAt(pathNow()) ?? null,
          ...(beside === undefined ? {} : { beside: { ...beside, device: null } }),
        });
      },
      // The key it was at when it was pressed, not the one this width has now: a window that was turned between is still undone.
      restore: text => {
        const mark = markOf(text);
        layouts.restore(mark.path, mark.device ?? undefined);
        // The phone's key goes back only while it still holds what the press wrote: a phone value chosen later is the person's own.
        if (mark.beside !== undefined && layouts.valueAt(mark.beside.path) === mark.beside.value)
          layouts.restore(mark.beside.path, mark.beside.device ?? undefined);
      },
      // The setting at the width it was pressed at, not at this one: Undo stays after a window is turned between.
      readAt: text => spec.valueOf(inForce(), viewportOf(markOf(text).path)),
      subscribe,
      kept: () => layouts.persisted,
      everywhere: {
        available: () => ports.shared?.() !== undefined,
        write: async value => {
          const shared = need();
          const path = pathNow();
          const word = spec.toLayout(value);
          // Everything that can refuse comes before the first write: the file is read, then the machine's own route is asked.
          const file = await readLayoutFile(shared.kernel);
          const before = overrideIn(file.text, path);
          // A wide press for every device keeps the phones where they are: their key is written in the same step.
          const phoneBefore = overrideIn(file.text, spec.keys.phone);
          const beside =
            ports.viewport() === 'wide' && phoneBefore === undefined && !spec.phoneOwn(ports.base())
              ? { path: spec.keys.phone, value: phoneWord(ports.base()) }
              : undefined;
          const changes = [
            { path, value: word },
            ...(beside === undefined ? [] : [{ path: beside.path, value: beside.value }]),
          ];
          try {
            await shared.layouts.call('PATCH /v1/layouts/current', { body: { changes } });
          } catch (error) {
            // The answer may have been lost after the machine took it: look at the file once more before saying anything.
            const after = await readLayoutFile(shared.kernel).catch(() => undefined);
            if (after === undefined)
              throw Object.assign(new Error('It may not have been kept: look in Settings.'), { maybeKept: true });
            if (overrideIn(after.text, path) !== word) throw error;
          }
          const device = layouts.valueAt(path);
          // This device has heard the new layout before its own key goes, so the value never shows as the old one in between.
          await shared.refresh().catch(() => undefined);
          if (device !== undefined) layouts.restore(path, undefined);
          return JSON.stringify({
            path,
            device: device ?? null,
            shared: before ?? null,
            ...(beside === undefined ? {} : { beside: { ...beside, device: null, shared: null } }),
          } satisfies Mark);
        },
        undo: async (text, value) => {
          const shared = need();
          const mark = markOf(text);
          const fresh = await shared.refresh();
          if (fresh === undefined) throw new Error('This machine did not answer, so nothing was put back.');
          if (spec.valueOf(fresh, viewportOf(mark.path)) !== value)
            throw new Error('Another device changed it since, so nothing was put back.');
          if (layouts.valueAt(mark.path) !== undefined)
            throw new Error('This device chose its own since, so nothing was put back.');
          const file = await readLayoutFile(shared.kernel);
          // The check and the write are one step: the file just read, with its revision, is what both look at.
          if (overrideIn(file.text, mark.path) !== spec.toLayout(value))
            throw new Error('Another device changed it since, so nothing was put back.');
          const wide = withOverride(file.text, mark.path, mark.shared ?? undefined);
          // The phone's key goes back only while it still holds what the press wrote; a later phone choice stays.
          const back =
            mark.beside !== undefined && overrideIn(file.text, mark.beside.path) === mark.beside.value
              ? withOverride(wide, mark.beside.path, mark.beside.shared ?? undefined)
              : wide;
          await writeLayoutFile(shared.kernel, file, back);
          layouts.restore(mark.path, mark.device ?? undefined);
          await shared.refresh().catch(() => undefined);
        },
      },
    };
  };

  return Object.fromEntries(Object.entries(SPECS).map(([name, spec]) => [name, bound(spec)]));
}
