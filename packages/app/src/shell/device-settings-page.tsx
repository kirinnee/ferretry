import { leftOutSays } from '../layout/required-parts.ts';
import { themeLeftOutSays } from '../theme/contrast-floor.ts';
import { COLOUR_TOKENS } from '../theme/tokens.ts';
import { SettingGroup } from '../compose/setting-row.tsx';
import { distinctDaemonName } from '../daemons/machine-names.ts';
import { daemonSettingsHref, deviceSettingsHref } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { Loading } from '../ui/loading.tsx';
import { useRuntimeVersion, useShell, useThemeLeftOut } from './context.tsx';
import { AskBeforeClosingSetting } from './device-ask-before-closing.tsx';
import { TabOrientationSetting } from './device-tab-orientation.tsx';
import { HomeMachineSettings } from './device-home-machine.tsx';
import { CachedDataSetting } from './device-cached-data.tsx';
import { DeviceAppearance } from './device-appearance.tsx';
import { APPEARANCE_PANELS, DevicePanels } from './device-panels.tsx';
import { ComputersList, computerStateOf } from './dead-computer.tsx';
import { Link } from './link.tsx';
import { cameFromStop, stopOf } from './machine-stop.ts';
import { useEffect } from 'react';

/**
 * This device's settings as a page of their own (§5.2): theme, mode, text size, motion; saved in this browser, never on a daemon.
 * This is the RECOVERY page: it is drawn only when there is no machine to put them inside of (an unpaired device, or a
 * selected machine this browser cannot use at all, by the same `stopOf` answer the stop page is drawn on, whose Connection
 * link comes here). Everywhere else `/settings` (an old bookmark) REPLACES itself with the section of the selected
 * machine's Settings, `/d/<daemon>/settings/device`.
 */
export function DeviceSettingsPage() {
  const { runtime } = useShell();
  const router = useRouter();
  useRuntimeVersion(runtime);
  const daemons = runtime.daemons.groups().flatMap(group => group.daemons);
  // A selected, still-paired machine whose pages are not blocked: the section lives inside its Settings. No selection is
  // never guessed at (the list below names each machine), as Home does.
  const { selected } = runtime.daemons.snapshot();
  const inside =
    !cameFromStop(window.location.search) &&
    selected !== null &&
    runtime.daemons.get(selected) !== undefined &&
    stopOf(runtime, selected) === undefined &&
    // A machine that is known not to answer (silent, turned this device away, replaced) is not a place to send a person to:
    // Settings opens HERE, where it can be removed. One still connecting is: the redirect must not wait for it to answer.
    ['answering', 'connecting'].includes(computerStateOf(runtime, selected).kind)
      ? deviceSettingsHref(selected)
      : undefined;
  useEffect(() => {
    if (inside !== undefined) router.navigate(inside, { replace: true });
  }, [inside, router]);
  if (inside !== undefined) return <Loading className="fy-loading--fill" kind="page" label="Opening settings…" />;
  return (
    <section className="fy-page">
      <h1>This device</h1>
      {/* The computers come first on this page: with none answering, removing one or pairing another is what a person came for. */}
      <ComputersList />
      {/* The way back: each paired daemon keeps its own settings (what it runs, who may reach it), apart from these. */}
      {daemons.length === 0 ? null : (
        <ul className="fy-settings-daemons" aria-label="Daemon settings">
          {daemons.map(daemon => (
            <li key={daemon.daemon}>
              <Link
                to={daemonSettingsHref(daemon.daemon)}
              >{`Settings for ${distinctDaemonName(daemon, daemons)}`}</Link>
            </li>
          ))}
        </ul>
      )}
      {/* With no machine to hold the sections, the recovery page keeps both: how it looks, then the device itself. */}
      <AppearanceSettingsBody />
      <DeviceSettingsBody computers={false} />
    </section>
  );
}

/**
 * What the APPEARANCE page holds: the look (style, palette, colour mode, text size, motion) and the device panels that
 * are about how things are drawn, not about the device (chat width, message marks). Saved in this browser.
 */
export function AppearanceSettingsBody() {
  return (
    <>
      <DeviceAppearance />
      <DevicePanels slot="device.settings" only={APPEARANCE_PANELS} />
    </>
  );
}

/**
 * What THIS DEVICE page holds: only what is about this browser itself: its notifications, where links open, how it
 * reaches the machine, installing the app, what it stores. Drawn by the bare device page and by the section of a
 * machine's Settings alike. How it LOOKS is the Appearance page.
 */
export function DeviceSettingsBody({ computers = true }: { readonly computers?: boolean } = {}) {
  const { layout, plan, scroll } = useShell();
  const themeLeftOut = useThemeLeftOut();
  const colours = themeLeftOut.filter(token => (COLOUR_TOKENS as readonly string[]).includes(token)).length;
  return (
    <>
      {/* Every computer this device knows, with its state and a Remove: this device's own, so it needs no computer to answer. */}
      {computers ? <ComputersList /> : null}
      {/* Panels plugins declare in device.settings (S4, M3): no machine needed, by order. */}
      <DevicePanels slot="device.settings" except={APPEARANCE_PANELS} />
      <HomeMachineSettings />
      <SettingGroup label="Tabs">
        <TabOrientationSetting />
      </SettingGroup>
      <SettingGroup label="Closing tabs">
        <AskBeforeClosingSetting />
      </SettingGroup>
      <SettingGroup label="Storage">
        <CachedDataSetting onClear={async () => scroll.clear()} />
      </SettingGroup>
      {/* Which layout is in use is a fact of its own, said quietly under the groups, not as a bare line of page text. */}
      <p className="m-0 px-1 pt-3 text-meta text-muted" data-layout-in-use="">
        Layout in use: <code>{layout.layout.id}</code>
        {layout.kind === 'refused' ? (
          <span className="text-warn" role="status">
            {` — the layout "${layout.refused}" was refused: ${layout.issues[0]?.message ?? 'a name it holds is not installed'}`}
          </span>
        ) : null}
        {/* What the file left out that no file may (a permission prompt, "Needs you", the way to Settings): one plain sentence, the parts are drawn anyway. */}
        {plan.leftOut.length > 0 ? (
          <span className="text-warn" role="status">
            {` — ${leftOutSays(plan.leftOut)}`}
          </span>
        ) : null}
      </p>
      {plan.leftOut.length > 0 ? (
        <details className="m-0 px-1 text-meta text-muted" data-layout-left-out="">
          <summary className="min-h-[44px] cursor-pointer text-accent underline">Show</summary>
          <ul className="m-0 pl-5">
            {plan.leftOut.map(name => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {/* What the theme file set that the page left out so text and controls stay readable: said in one sentence, the names behind Show. */}
      {themeLeftOut.length > 0 ? (
        <>
          <p className="m-0 px-1 pt-1 text-meta text-warn" data-theme-left-out="" role="status">
            {themeLeftOutSays(colours, themeLeftOut.length - colours)}
          </p>
          <details className="m-0 px-1 text-meta text-muted">
            <summary className="min-h-[44px] cursor-pointer text-accent underline">Show</summary>
            <ul className="m-0 pl-5">
              {themeLeftOut.map(token => (
                <li key={token}>
                  <code>{token}</code>
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
    </>
  );
}
