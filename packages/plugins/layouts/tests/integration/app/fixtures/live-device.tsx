/**
 * A fake DEVICE for the Layout page. With `live`, it behaves like the real one (`DeviceLayoutStore`): a change is laid onto
 * this device's overrides and the layout in force follows, so the page, which saves on this device first, moves under a pointer.
 * Without it (the default of the preview scenes) the device is still: a click saves nothing and no row ever changes, which is
 * what those scenes' scripted frames and clicks were written against.
 */
import { applyOverrides, type DeviceLayout, type LayoutOverrides, setDeviceOverride } from '@ferretry/app';
import type { NavCatalogItem } from '@ferretry/app';
import { useMemo, useRef, useState } from 'react';
import { DEFAULT_LAYOUT } from '../../../../contract/index.ts';
import { LayoutSettings } from '../../../../app/features/layout/layout-settings.tsx';
import type { LayoutsConnection } from '../../../../app/lib/layouts-connection.ts';

export function LiveDeviceSettings({
  connection,
  navCatalog,
  initial = {},
  live = false,
}: {
  readonly connection: LayoutsConnection;
  readonly navCatalog?: readonly NavCatalogItem[];
  readonly initial?: LayoutOverrides;
  readonly live?: boolean;
}) {
  const [overrides, setOverrides] = useState<LayoutOverrides>(initial);
  // Two writes in one handler (a list saves its order and its hidden places together) must each see the one before.
  const latest = useRef<LayoutOverrides>(initial);
  const keep = (next: LayoutOverrides): void => {
    latest.current = next;
    setOverrides(next);
  };
  // The layout in force keeps its identity until a change, as the shell's does.
  const inForce = useMemo(() => applyOverrides(DEFAULT_LAYOUT, overrides) ?? DEFAULT_LAYOUT, [overrides]);
  const device: DeviceLayout = {
    overrides,
    base: DEFAULT_LAYOUT,
    inForce,
    set: (path, value) => {
      if (!live) return undefined;
      const edited = setDeviceOverride(DEFAULT_LAYOUT, latest.current, path, value);
      if (!edited.ok) return edited.error;
      keep(edited.overrides);
      return undefined;
    },
    reset: () => {
      if (live) keep({});
    },
  };
  return (
    <LayoutSettings connection={connection} device={device} {...(navCatalog === undefined ? {} : { navCatalog })} />
  );
}
