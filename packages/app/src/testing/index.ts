/** Shared app test harnesses, copied from today's PWA. */
export {
  fakeCarrier,
  fakeDeviceClaims,
  type FakeCarrier,
  type FakeDeviceClaims,
  type FakeDeviceClaimsOptions,
  connector,
  pairOnLeg,
  pairOverCarriers,
  WebCryptoRelayCrypto,
} from '../connect/testing.ts';
export { noteClientDaemon } from '../connect/daemon-of.ts';
export { noteClientDrafts } from '../storage/held-drafts.ts';
export { DaemonClient } from '../client/daemon-client.ts';
export { ensureDom, interact, type Mounted, mount, must, pressKey, unregisterDom } from './dom.ts';
export { render, run, runAsync, runUntil } from './react.ts';
export { settleUntil } from './settle.ts';
export { ARRIVING, arrived } from './arriving.tsx';
/** The page's own lines (`ui/page-lines.tsx`) as the frame draws them: a plugin suite mounts them beside its menu and reads what a person sees. */
export { forgetPageLines } from '../ui/page-line-store.ts';
export { forgetDeviceBusy } from '../busy/device-busy.ts';
export { PageLines } from '../ui/page-lines.tsx';
export { pageSays } from './page-says.ts';
export { dialogSeen, focusBackOnMenuButton, runMenuRow, ShuttingMenu } from './shutting-menu.tsx';
export {
  readCssWithImports,
  readPaletteCss,
  readStyleFile,
  readStylePackCss,
  readThemeCss,
  themeStylesDir,
} from './theme-css.ts';
// What a plugin's test needs to resolve a theme colour the way the browser would, without reaching into the app's files.
export { PALETTE_IDS, STYLE_IDS } from '../theme/catalog.ts';
export { type Rgba, resolveColour, type ThemeMode, tokenMap } from '../../tests/support/theme-tokens.ts';
export { RouterProvider } from './router.tsx';
export { WithAppHooks } from './app-hooks.tsx';
export { type PlacedPanel, WithSlotPanels } from './slot-panels.tsx';
/** A per-daemon view's place (shell contract S1) set by hand, for a plugin suite that draws a view outside the shell. */
export { WithViewPlace } from '../shell/view-place.tsx';
/** The frame's one Quote button, for a plugin suite that proves which machine and reference its surface names. */
export { QuoteSelection } from '../shared/quote-selection.tsx';
/** A plugin's device view drawn as the shell draws it, over the real fragment taker (shell contract S3). */
export { type DeviceViewHarness, deviceViewHarness, fakeReachRow } from './device-view.tsx';
export { manualScheduler } from './live-scheduler.ts';
export { installManualClock, type ManualClock } from './manual-clock.ts';
/** The real compiled manifests' slot wiring and dependency graph, read-only, for a plugin's own slot suite. */
export {
  consumesOf,
  contributedSlots,
  dependenciesOf,
  panelsInSlot,
  pluginIds,
  reachFrom,
  slotsPlacedBy,
} from './slot-wiring.ts';
/** The pill the shell draws on a nav entry over a plugin's `navBadges`, and the context it reads the runtime from: a plugin suite reads the real count. */
export { ShellContext } from '../shell/context.tsx';
/** The line a plugin's answer that did not count is told in, as the frame mounts it. */
export { NotCountedNotices } from '../notices/not-counted.tsx';
/** What the Requests window offers of a kind's card nobody saw to its end. */
export { allInSight } from './all-in-sight.ts';
export { unseenFoot, type UnseenFoot } from './unseen-request.tsx';
export { NavCount } from '../shell/device-panels.tsx';
export {
  LEASE_ENDS,
  newDaemonIdentity,
  readyFrame,
  relayCrypto,
  ScriptedDaemon,
  settle as settleRelay,
  testDevice,
  testSessionId,
} from './relay.ts';
export {
  type RotatingDaemonOptions,
  type RotatingDial,
  type RotatingRequest,
  rotatingDial,
} from './rotating-daemon.ts';
/** A ferret workspace's instance store and its provider, for a plugin suite that proves its panel's tab actions. */
export { WorkspaceInstances } from '../shell/workspace-instances.ts';
export { WorkspaceInstancesProvider } from '../shell/workspace-instances-context.tsx';
/** The shell's tab row and the tab it draws: a plugin suite proves what its instance tabs look like on the real row. */
export { type NewTabChoice, type PhoneTab, SideTabRow } from './shell.ts';
/** A suite forgets the install answer a hook held, so the next read starts from storage again. */
export { forgetInstallAnswer } from '../shell/install-offer.ts';
