/**
 * `@ferretry/app` — THE APP SHELL'S PUBLIC API (§2.1, §5): what a plugin's app half may import from the shell. The
 * shell holds no feature; this is the seam plugin halves plug into. See `packages/app/README.md`.
 *
 * Subpaths: `@ferretry/app/ui` (the shared UI kit) and `@ferretry/app/testing` (fakes for the connect interface).
 */

// ─── the numbers and the page look the frames that run code share with the plugins that open them ───────────────────────────
export * from './fy-render/index.ts';

// ─── reaching a daemon: what Access and Connections provide (§4.8, §4.13) ─────────────────────────────────────────
// The encoder itself is `@ferretry/std/qr` (one copy, so the Catalogs CLI can draw with it too); this is the app halves' seam.
export { localQr, MAX_QR_VERSION, QrEncodeError, type QrMatrix } from '@ferretry/std/qr';
export {
  CARRIER_TAKERS,
  CLAIM_TAKERS,
  type CarrierDialer,
  type CarrierControl,
  type ConnectPorts,
  type DaemonlessPorts,
  type PairedList,
  type ChooseDaemonOptions,
  type ChosenDaemon,
  type DaemonlessScreenProps,
  type DaemonlessViews,
  type DeviceClaims,
  type BackgroundViewProps,
  type DeviceViewProps,
  type DirectoryFetch,
  type HostedRelayState,
  type PairedOver,
  type PairingAttempt,
  type PairingCarriers,
  type PairingLeg,
  type PairDirectInput,
  type PairingKey,
  type NavShortcut,
  type NavShortcutsSource,
  provideToShell,
  registeredDaemonless,
  type ShellAppImplementation,
  type ShellProvides,
} from './connect/provides.ts';
export { CONTROL_UNREACHABLE, type DirectDial, PairingOutcomeUnknownError } from './connect/connector.ts';
export { daemonOfClient } from './connect/daemon-of.ts';
export { type DraftDoor, type DraftRow, draftDoorOfClient, MAX_DRAFT_BYTES } from './storage/held-drafts.ts';
export {
  isFenceRefusal,
  PAIRING_CLEARED_REASON,
  PREFERENCE_CHANGED_REASON,
  STALE_WALK_REASON,
  RELAY_PLACES_TAKEN,
} from './session/session-error.ts';
export { directDial, type DirectDialOptions, directSessionUrl, type SocketLike } from './session/direct-dial.ts';
export {
  PAIRING_REFUSED_REASON,
  type DeviceKeyRotation,
  type RelayClientSocket,
  RelayPairingRefusedError,
  type RelayPairingOutcome,
  RelayClientSession,
  type RelayClientSessionDependencies,
  RelayJoinRefusedError,
  RelaySessionError,
  type RelayTunnelAnswer,
  RelayStreamRefusedError,
  type SessionDeviceClaim,
} from './session/session-client.ts';
export {
  type AmendedRotation,
  answerBody,
  type CarrierDial,
  type CarrierSocketEvents,
  type CarrierWalkSocket,
  fromBase64Url,
  NO_DEVICE_KEY,
  type RotatingSession,
  type RotationRequest,
  type SessionKeyRotation,
  toBase64Url,
} from './session/session-transport.ts';
export { RelayKeyHandleError, WebCryptoRelayCrypto } from './session/webcrypto.ts';
export {
  DaemonIdSchema,
  HEARTBEAT_GRACE_SECONDS,
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  type OwnerPayload,
  OwnerPayloadSchema,
  type PrivateKeyHandle,
  type RelayCrypto,
  RELAY_CLOSE_CODES,
} from './session/wire/index.ts';

// ─── the one passkey prompt: what Access provides, and where every daemon call consults it (G95, G105) ──────────
export {
  PASSKEY_TAKERS,
  type PasskeyAsk,
  type PasskeyHandler,
  type PasskeyNeed,
  type PasskeyPorts,
  type PasskeyProvision,
  type PasskeyRefusal,
  type PasskeyWords,
  type PromptOrigin,
  requestOrigin,
} from './passkey/passkey.ts';
export { useLockedDaemons, usePasskeyAsk } from './shell/passkey-mount.tsx';
export {
  useCloseOverlay,
  useOverlayOwnChat,
  useOverlayRoute,
  useOwnOverlayHead,
  useSheetMenu,
  PageCoveredProvider,
  useHeadCovered,
  useNothingHere,
  usePageCovered,
} from './shell/overlay-layers.tsx';
export { PageStripPlace, usePageStripPlace } from './shell/page-strip.tsx';
export {
  type OpenedBy,
  type TabMenuGesture,
  useSwallowLiftClick,
  useTabMenuGesture,
} from './shell/tab-menu-gesture.ts';
export { useHoldsPage } from './shell/page-in-use.ts';
export { openHeldRequest } from './shell/open-held-request.ts';
export { type HeldFiles, publishHeldFiles } from './shell/held-files.ts';
export { type RequestAlong, RequestAlongProvider, useRequestAlong } from './shell/request-along.tsx';
export {
  NOT_HERE_WORDS,
  REQUEST_WAITS,
  RequestAnswer,
  RequestBody,
  RequestButtons,
  RequestHere,
  type RequestHereProps,
  RequestLine,
  useGuardedHere,
  useLiveAfter,
  useRequestInFront,
} from './shell/request-card.tsx';
export { useRequestsMustWait, useRequestsWait } from './shell/request-wait.ts';
export { SurePresses } from './shell/sure-presses.tsx';
export {
  forgetStoodPress,
  noteRequestPress,
  STOOD_STILL,
  type StoodStill,
  useStoodStill,
} from './shell/use-stood-still.ts';
export {
  type AskRef,
  openRequest,
  publishRequestFeed,
  type RequestFeed,
  type RequestSurface,
  useRequestFeed,
  publishRequestCards,
  type RequestCard,
  type RequestCardHooks,
  type RequestKind,
  requestOpens,
  COMING_MS,
  expectRequestOnScreen,
  holdRequestOnScreen,
  isRequestOnScreen,
  useRegisterRequestKind,
  settleRequestComing,
  useRequestComing,
  useRequestHeld,
  useRequestOnScreen,
  useRequestOnScreenTitle,
  useRequestsOnScreen,
  useRequestCardAsks,
  useRequestKinds,
} from './shell/request-kinds.ts';

// ─── the paired daemons ────────────────────────────────────────────────────────────────────────────────────────────
export {
  type DaemonList,
  type DaemonListSnapshot,
  daemonOrigin,
  daemonTitle,
  type MachineGroup,
  MAX_DAEMONS,
  type PairedDaemon,
  PairedDaemonSchema,
  type PairingInput,
} from './daemons/daemon-list.ts';

// ─── the per-daemon client a half talks through (§9.6) ─────────────────────────────────────────────────────────────
export { fillPath, HEALTH_ROUTE, INVENTORY_ROUTE, type ShellPluginClient } from './client/daemon-client.ts';
export type { BlockReason, InventoryEntry, Standing } from './client/inventory.ts';
export { UPDATE_DAEMON_COMMAND } from './client/sentences.ts';
export {
  DAEMON_REPLACED_CLOSE_CODE,
  DaemonCallError,
  isCarrierOutage,
  type SocketListeners,
  type TransportSocket,
  isCarrierDrop,
} from './client/transport.ts';
export type { View } from './surfaces/halves.ts';
export type { GeneratedSurfaces, SurfaceEntry } from './surfaces/registry.ts';

// ─── a poll beside the event feed (today's feed-aware-poll) ───────────────────────────────────────────────────────
export {
  browserFeedAwarePollEnvironment,
  FEED_EVENT_SETTLE_MS,
  type FeedAwarePollEnvironment,
  type FeedAwarePollOptions,
  type LiveFeedSignal,
  startFeedAwarePoll,
  startVisiblePoll,
  whileVisible,
} from './poll/feed-aware-poll.ts';

// ─── what a screen reads and does (one read hook, one action hook) ────────────────────────────────────────────────
export { type Action, useAction } from './hooks/use-action.ts';
export { type Read, type ReadCall, useRead } from './hooks/use-read.ts';
export { useKeptRead } from './kept/use-kept-read.ts';
export { andKeep, fromKept, isNotKept, isOver, type KeptClient, keptFirst } from './kept/kept-client.ts';
export { ReadAhead, useAhead, useQuietMoment } from './kept/read-ahead.tsx';
export { sameAnswer } from './kept/same-answer.ts';
export { type ReadTickets, readTickets, useReadTickets } from './hooks/read-tickets.ts';
export { type BackgroundRead, type RereadClient, type RereadSource, useReread, whenEvent } from './hooks/use-reread.ts';

// ─── a call or a dictation that runs, so that nothing opens by itself over it ───────────────────────────────────────
export { holdDeviceBusy, useDeviceBusy } from './busy/device-busy.ts';
// ─── "your answer did not count", said wherever the person is (one function writes the words) ──────────────────────
export {
  dismissNotCounted,
  type NotCounted,
  type NotCountedBy,
  type NotCountedKind,
  notCountedWords,
  tellNotCounted,
} from './notices/not-counted.tsx';

// ─── layout, slots, theme (§5.2, §5.3) ────────────────────────────────────────────────────────────────────────────
export type { OwnerLayout } from './layout/daemon-layout.ts';
export { LAYOUTS_PLUGIN } from './layout/daemon-layout.ts';
export type { NavEntry, PanelRef, ScreenRef, SideHolds } from './layout/engine.ts';
/** @public Layouts' Settings tab lists the fixed set of nav places (label, icon, order) to reorder and hide (§5.3: a layout names places, it never types them). */
export { type NavCatalogItem, useAbsentPanels, useNavCatalog } from './layout/nav-catalog.ts';
/** @public §5.3: Layouts' navigation chips draw the icon of the place they stand for, at the shell's one size and weight. */
export { Icon as NavIcon } from './shell/icons.tsx';
/** @public docs/plugin-loading.md: one tile for a plugin everywhere it is named: its icon from the app's set, else its initials (hidden from a screen reader; the name stands beside it). */
export { hasIcon, initialsOf, PluginSign } from './shell/plugin-sign.tsx';
export {
  applyOverrides,
  checkLayout,
  DEFAULT_LAYOUT,
  type InstalledViews,
  type Layout,
  type LayoutIssue,
  type LayoutOverrides,
  resolveLayout,
  setDeviceOverride,
  type Viewport,
} from './layout/layout.ts';
/** @public docs/home-page.md: the parts and the count a plugin draws its place on a computer's first page with (`home/home-page.tsx`). */
export { FactRow, HomeCard, NeedLine, QuietFact, WeekBars } from './home/home-parts.tsx';
export {
  NeedsBoard,
  type NeedsAnswer,
  type NeedsSaid,
  type NeedTone,
  useNeeds,
  useNeedsAnswers,
  useNeedsTotal,
} from './home/needs-board.tsx';
/** @public docs/home-page.md: a place on the first page reads again when its computer comes back (`home/computer-back.ts`). */
export { answeredNow, staleAfterGap, useComputerBack } from './home/computer-back.ts';
export { isOfNow, useAnswersSince } from './home/returned-at.ts';
/** A page that draws the logins and stays open keeps its list of now: Status (Usage), the list of logins and a login's own page (Logins). */
export { type ListOnPage, useListOfNow } from './home/list-of-now.ts';
export { type JustAsked, type JustAskedRow, useFerretJustAsked, useFerretsAsking } from './home/just-asked.ts';
export { FRAME_SLOTS, isFrameSlot, isSlotName, PANEL_SLOTS, SHELL_ITEMS } from './layout/slots.ts';
/** @public Layouts' Settings tab reads and writes this device's own layout choice (§5.3: the app's saved data, no route). */
export { type DeviceLayout, useDeviceLayout, useDeviceViewport } from './shell/use-device-layout.ts';
/** @public A plugin screen mounts the panels contributed to a slot it offers (§5.2); `PanelReplace` lets them stand in for a body the screen can draw itself. */
export {
  PanelReplace,
  PanelSlot,
  useSlotHasPanels,
  useSlotHasUsablePanels,
  useSlotPanels,
  useSlotPanelUsable,
} from './shell/views.tsx';
/** @public The ferret page's body: the chat beside the `ferret.side` panels, or on a phone one at a time behind chips and "+" (§5.2). */
export { FerretWorkspace } from './shell/ferret-workspace.tsx';
export {
  useWorkspaceInstanceList,
  useWorkspaceInstances,
  useWorkspaceTabMark,
} from './shell/workspace-instances-context.tsx';
export { useVisitState } from './shell/visit-memory.ts';
export { hasSidePanelListener, requestSidePanel } from './shell/side-panel-request.ts';
/** @public The small button in a ferret chat's header bar that opens and closes the side column; Conversation draws it (§5.2). */
export { SidePaneToggle } from './shell/side-pane-toggle.tsx';
export type { AgentProcessFacts } from './shell/ferret-workspace-model.ts';
/** @public A panel of a ferret's page asks its workspace to bring another panel of the same ferret on screen (a phone shows one at a time; §5.2). */
export {
  type FerretWorkspaceActions,
  FerretWorkspaceActionsProvider,
  useFerretWorkspace,
} from './shell/ferret-workspace-actions.tsx';
/** @public A panel acts on its host's one-shot request (`PanelIntent`), once per request id and only for the action it owns (§5.2). */
export { usePanelIntent } from './shell/panel-intent.ts';
/** @public A plugin's app-wide listener says a panel wants to be shown; the ferret's page shows it, or its row gets the dot (`panel-reveal.ts`, §5.2). */
export {
  announcePanelReveal,
  type PanelRevealEvent,
  showLoopHere,
  showPullHere,
  showTaskHere,
  showTopicHere,
  taskBesideAddress,
  taskPageAddress,
  topicAddress,
  usePanelRevealMark,
} from './shell/panel-reveal.ts';
export { forSubject } from './shell/for-subject.ts';
/** @public A plugin's command bar entries (its app half's `shell.commands`), built per daemon by the bar (§5.1). */
export {
  type DestinationDecl,
  destinationCommands,
  type PluginCommandContext,
  type PluginCommandSource,
} from './shell/command-sources.ts';
/** @public An app hook another half offers (`<offerer>.<name>`): the provider's `shell.hooks`, the offerer's `useAppHook` (§5.2). */
export {
  type AppHookContext,
  type AppHookProvider,
  type AppHookProviders,
  useAppHook,
  useCompiledPlugins,
  useDeviceSync,
  usePluginOff,
  usePluginOffered,
} from './shell/app-hooks.ts';
/** @public `fy setting` (docs/chat-settings.md): a plugin binds the settings it declares, and Conversation's card reads them. */
export {
  type SettingBinding,
  type SettingBindingsProvider,
  type SettingEverywhere,
  type SettingHere,
  type SettingPreviewer,
  useSettingsHere,
} from './shell/setting-bindings.ts';
/** @public docs/harness-dialogs.md: which harness prompt cards (permission, dialog) are shown in a ferret's chat: the card's plugin reports, the chat's ask surfaces read (`shell/harness-prompt-cards.ts`). */
export {
  harnessPromptCardsOf,
  reportHarnessPromptCard,
  useHarnessPromptCards,
  useReportHarnessPromptCard,
} from './shell/harness-prompt-cards.ts';
/** @public §14: what a screen reads of Device Sync — the machine's sealed copy and stream, and where the screen reads from (`shell/device-sync.ts`). */
export type { DeviceSync, SyncMode } from './shell/device-sync.ts';
export type { Connection, ObjectView } from './sync/store.ts';
/** @public This device's theme, read on any screen, daemon-less ones included (§5.2: a device setting; shell contract S9). */
export {
  type DevicePaired,
  type DevicePairedMachine,
  type DeviceTheme,
  useDevicePaired,
  useDeviceTheme,
} from './shell/device-context.tsx';
/** @public §5.2: the app build this browser runs, and how it stands against the machine (the stop page's own compare), so Updates can say whether it matches. */
export { useAppBuildStanding, useAppVersion } from './shell/context.tsx';
export type { BuildStanding } from './shell/runtime.ts';
/** @public docs/updating.md: the one press that puts the newest preview in, for Settings › Updates; the stop page draws the same. */
export { DoorSchema as UpdateDoorSchema, type PublicBuild } from './shell/update-door.ts';
export { UpdateNow, type UpdateDoorHold, updateNowWords, useUpdateDoor } from './shell/update-now.tsx';
/** @public Where a per-daemon view is drawn — its machine, feed and authority — and how a control shows for it (§5.2; shell contract S1). */
export {
  type Authority,
  type Axis,
  CAPABILITY_NAMES,
  type CapabilityName,
  controlState,
  useViewPlace,
  type ViewPlace,
} from './shell/view-place.tsx';
export {
  COLOUR_TOKENS,
  SPACING_TOKENS,
  type ThemeItem,
  ThemeItemSchema,
  type ThemeToken,
  TYPE_TOKENS,
  themeProperties,
} from './theme/tokens.ts';
export {
  DEFAULT_PALETTE,
  DEFAULT_STYLE,
  PALETTES,
  type PaletteEntry,
  type PaletteId,
  STYLES,
  type StyleEntry,
  type StyleId,
  swatchAttributes,
} from './theme/catalog.ts';
export { CODE_FACE_URLS } from './theme/fonts.ts';
export * from './theme/render-contract.ts';
export {
  DEFAULT_THEME_PREFERENCE,
  type ThemeMode,
  type ThemePreference,
  ThemePreferenceSchema,
} from './theme/preferences.ts';

// ─── routing ───────────────────────────────────────────────────────────────────────────────────────────────────────
export { type NavigateOptions, type RouterController, useOptionalRouter, useRouter } from './router/router.tsx';
// ─── other paired daemons, for a page that reads several (the Warden page) ───────────────────────────────────────
export {
  distinctDaemonName,
  machineDisplayOrder,
  reconcileMachineOrder,
  replacedPairing,
} from './daemons/machine-names.ts';
export { usePairedDaemons } from './shell/daemon-access.ts';
/** @public The same plugin on every paired machine (§5.1; shell contract S2): each row's place and the plugin's own client. */
export { type DaemonReach, useEveryDaemon, useNoReach, useNoReaches } from './shell/every-daemon.ts';
export type { NoReach } from './shell/plugin-identity.tsx';
// ─── declared fragments, device views and the in-memory hand-off (shell contract S3) ─────────────────────────────
export { type FragmentDecl, FRAGMENT_KEY } from './router/address.ts';
export { type FragmentArrival, useFragment } from './shell/use-fragment.ts';
export {
  type InstallOutcome,
  type InstallPlatform,
  type InstallPrompt,
  useInstallPrompt,
} from './shell/install-prompt.ts';
export { type InstallOffer, type InstallOfferKind, useInstallOffer } from './shell/install-offer.ts';
export { type NavForm, useNavForm } from './shell/device-panels.tsx';
export { handOff, type OwnScreenRef, useHandOff, useOwnScreen } from './shell/hand-off.ts';

export {
  type AddressPlace,
  addressPlace,
  DEVICE_SETTINGS_HREF,
  daemonHomeHref,
  daemonSettingsHref,
  deviceSettingsHref,
  HOME_HREF,
  pairAgainHref,
  type Route,
  type RouteTable,
  routeTable,
} from './router/routes.ts';
export { notificationTapTarget, PUSH_TAP_SCREENS } from './router/tap-target.ts';
export {
  notificationClickUrl,
  notificationUrl,
  PUSH_ASK_PATTERN,
  PUSH_FERRET_PATTERN,
  type PushMachine,
  pushMachineOf,
} from './worker/notifications.ts';
// The page's half of a notification tap (S6) and of a clear: the inbox the entry point creates before the app mounts.
export {
  attachNotificationOpens,
  type NotificationOpen,
  NotificationOpenInbox,
  type NotificationOpenSource,
} from './worker/notification-open.ts';
export { type ClearRegistration, closeShownTags, type ShownNotification, shownTag } from './worker/push-clear.ts';

// ─── the reference grammar (docs/reference-standard.md) ───────────────────────────────────────────────────────────
export * from './references/grammar.ts';
export * from './references/reference-proof.ts';
export * from './references/listed-proof.ts';
export * from './references/asked-proof.ts';
export * from './references/reference-demand.ts';
export { ReferenceLink } from './references/reference-link.tsx';
export {
  type LadderStep,
  REFERENCE_KINDS,
  type ReferenceKindName,
  type ReferenceKindRow,
} from './references/reference-kinds.ts';
export { TopicMark } from './references/topic-mark.tsx';
export * from './references/reference-proof-props.ts';
export { askWhenListening, besideWay, chatAddress, useOpenBeside } from './references/open-beside.ts';
export {
  AddressesShown,
  AddressesStay,
  useAddressesStay,
  type LinkPlace,
  LinkPlaceProvider,
  useLinkPlace,
  type OwnPage,
  type OwnPages,
} from './links/own-pages.tsx';
export { type CodeDecorationRequest, type CodeNode, decoratedCodeNodes } from './references/code-spans.ts';

// ─── browser-side names and records (§9.4) ─────────────────────────────────────────────────────────────────────────
export { databaseName, localKey, speechModelCache } from './storage/names.ts';
export {
  type KeyValueStore,
  memoryStore,
  RECORD_FORMAT,
  readRecord,
  removeRecord,
  writeRecord,
} from './storage/records.ts';

// ─── shared browser facilities used by app halves ─────────────────────────────────────────────────────────────
export { Badge, Button, cn, FullscreenToggle, useDocumentVisible, useFullscreen } from './ui/index.ts';
export { lastLineInSight } from './ui/last-line.ts';
export { readAskBeforeClosing, useAskBeforeClosing, writeAskBeforeClosing } from './ui/ask-before-closing.ts';
export { type CloseAskRequest, CloseSurfaceAsk, useCloseSurfaceAsk } from './ui/close-surface-ask.tsx';
export { describeSurfaceOwnership, type SurfaceOwnership, type SurfaceOwnershipLabel } from './references/ownership.ts';
export { FY_REQUEST_ID_HEADER } from './client/request-id.ts';
// The device's link class (clean / A / B), read from Connections' port and held 30 s; Voice reads it to size its stream (V-2).
export { currentLinkClass, type LinkClass as DeviceLinkClass } from './client/link-class.ts';
export {
  type DeadlineSchedule,
  MACHINE_READ_DEADLINE_MS,
  MachineDeadlineError,
  realSchedule,
  untilAborted,
  withDeadline,
} from './client/machine-deadline.ts';
export {
  browserListRefreshEnvironment,
  LIST_REFRESH_MIN_MS,
  ListRefresh,
  type ListRefreshEnvironment,
} from './client/list-refresh.ts';

// ─── prose: Markdown and the kit around it (conversation-app plan C1-1 … C1-10) ───────────────────────────────────
export {
  Markdown,
  type MarkdownProps,
  locationFenceBody,
  referenceHasTrustedOrigin,
} from './prose/markdown.tsx';
export { CopyableFence, CopyableSpan } from './prose/markdown-copy.tsx';
export { CodeCopy } from './prose/code-copy.tsx';
export { MarkdownTable, type MarkdownTableProps } from './prose/markdown-table.tsx';
export { cellText, remarkTableLabels } from './prose/remark-table-labels.ts';
export {
  DEFAULT_TABLE_VIEW,
  parseTableView,
  TABLE_VIEW_KEY,
  type TableView,
  TableViewPreferenceStore,
  type TableViewStorage,
} from './prose/table-view-preference.ts';
export { MarkdownDiffView, type MarkdownDiffProps, type MarkdownDiffProvision } from './prose/markdown-diff.tsx';
export { type ProseProps, type ProseTerm, ProseView, type WhoseWords } from './prose/prose-view.tsx';
export { type LiveOnPage, ShownWhole } from './prose/shown-whole.tsx';
export {
  PROSE_WORDS_HOOK,
  type ProseWords,
  type ShownText,
  ShownTextProvider,
  useShownWords,
} from './prose/shown-words.tsx';
export { useProseFocusTarget, WorkProse } from './prose/work-prose.tsx';
export {
  type HeadingRequest,
  findHeading,
  headingWords,
  scrollToUpperThird,
  useHeadingLanding,
} from './prose/heading-landing.ts';
export { type ChangeBlock, type ChangeSegment, changeSegments } from './prose/change-segments.ts';
export { ChangesSince } from './prose/changes-since.tsx';
export { type ChangeReads, changeReads, type DocumentVersions } from './prose/document-versions.ts';
export { type LiveRead, useLiveRead } from './shared/use-live-read.ts';
export { PENDING_PROSE_ATTRIBUTE } from './prose/pending-prose.ts';
export {
  COMING_DRAWING_ATTRIBUTE,
  DRAWING_PLACE_ATTRIBUTE,
  END_LOOKS,
  END_STAYS_MS,
  holdsDrawing,
  whenEndStands,
} from './prose/still-coming.ts';
export {
  browserHeightStorage,
  deviceHeights,
  type HeightStorage,
  heightKey,
  RENDERED_HEIGHT_KEY,
  RenderedHeights,
} from './prose/rendered-height.ts';
export { CodeBlock, type CodeBlockProps } from './prose/code-block.tsx';
export {
  escapeHtml,
  fenceLanguage,
  type Highlight,
  highlightToHtml,
  isKnownLanguage,
  langFromPath,
  type Tokenizer,
  useHighlight,
} from './prose/highlight.ts';
export {
  type PageLink,
  type ReferenceMedia,
  type ReferenceMediaFile,
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  useReferenceSurface,
  WrittenBy,
} from './references/reference-surface.tsx';
export {
  type BrowserStatus,
  createSurfaceReferenceResolver,
  type SessionSurface,
  sessionSurfaces,
  type SurfaceScope,
  type TerminalListView,
  terminalIdForSurfaceKey,
} from './references/surface-references.ts';
export {
  asLocationError,
  accuracyLabel,
  browserLocationShareHost,
  cleanPlace,
  coordinatePair,
  formatLocationBlock,
  LOCATION_FENCE_LANGUAGE,
  LOCATION_TIMEOUT_MS,
  type LocationEnvironment,
  LocationError,
  type LocationFailureCode,
  type LocationFix,
  type LocationShareHost,
  parseLocationBlock,
} from './shared/location-share.ts';
export {
  type LocationDraft,
  LocationChip,
  PendingLocationChip,
  type PendingLocationChipProps,
} from './shared/location-chip.tsx';
export { type ClockEnvironment, clockOfInstant, type MessageClock } from './shared/message-clock.ts';
export {
  nameToneClass,
  StatusMark,
  statusMark,
  type StatusMarkInfo,
  type StatusMarkProps,
  type StatusMarkStatus,
  type StatusMarkView,
  TERMINAL_STATUSES,
  WAITING_STATUSES,
} from './shared/status-mark.tsx';
export { absoluteTime, relativeTime, statusLabel } from './shared/time-labels.ts';
export {
  viewerClock,
  type ViewerClock,
  viewerHour,
  viewerizeUtcStamps,
  viewerMoment,
  viewerTime,
  viewerZoneLabel,
  viewerZoneName,
} from './shared/viewer-time.ts';

// ─── mounting other plugins' views, and addressing screens ────────────────────────────────────────────────────────
export { RendererView, useRendererDraws } from './shell/renderer-view.tsx';
// The two pages onboarding's setup flow draws from the shell: name this machine, and this device's appearance.
export { type NameDecision, NameThisMachine } from './shell/name-machine.tsx';
export { DeviceAppearance } from './shell/device-appearance.tsx';
// The one arbiter for banners (one at a time, most important first) and for setup holding a machine's page.
export {
  BANNER_ORDER,
  type BannerId,
  BannerQueue,
  BannerQueueProvider,
  DEVICE_BANNER_SCOPE,
  useBanner,
  useSetupHold,
} from './shell/banner-queue.ts';
export { ScreenHrefProvider, type ScreenHrefOf, screenHref, useScreenHref } from './router/screen-href.ts';

// ─── the composer's shared kit: the editor, quoting, this device's controls and preferences ───────────────────────
export * from './compose/composer-editing.ts';
export * from './compose/live-markdown.ts';
export * from './compose/live-markdown-editor.tsx';
export * from './compose/md-compose.ts';
export * from './compose/quote.ts';
export * from './compose/command-words.ts';
export * from './compose/ferret-scope.ts';
export * from './compose/composer-keybinding.ts';
export * from './compose/controls.ts';
export * from './compose/device-controls.ts';
export * from './compose/setting-row.tsx';
// A panel that holds text a person typed and no Save has written reports it, so leaving the page asks first ('unsaved-guard.tsx').
export { useReportUnsaved } from './compose/unsaved-guard.tsx';
export * from './compose/setting-form.tsx';
export * from './compose/setting-preview.tsx';
export * from './compose/choice-cards.tsx';
export * from './compose/choice-list.tsx';
export * from './compose/option-bars.tsx';
export * from './compose/step-demo.tsx';
export * from './compose/step-page-frame.tsx';
export * from './compose/step-progress.tsx';
export * from './compose/context-readout.ts';
export * from './compose/context-ring.tsx';
export * from './compose/rings.tsx';
export * from './compose/use-location-share.ts';
export * from './compose/composer-draft.ts';
export { type DevicePreference, devicePreference } from './storage/device-preference.ts';
export {
  browserStorageProbe,
  keepStorage,
  keepStorageAtStart,
  type StorageNavigator,
  type StorageProbe,
  storageRefused,
  storageWarningAfterPairing,
} from './storage/keep-storage.ts';

// ─── the chat's chrome: receipts, command rows, the live readout, quoting, the reading position (C3-1 … C3-6) ──────
export { ReceiptMark, type SendReceiptKind } from './shared/receipt-mark.tsx';
export { CommandRow, commandOutputIsLong, commandOutputSummary, type SlashCommand } from './shared/command-row.tsx';
export {
  LiveStreamIndicator,
  type LiveStreamIndicatorProps,
  type LiveStreamState,
  liveStreamState,
  type SessionEventStreamStatus,
} from './shared/live-stream-indicator.tsx';
export {
  type CountUpOptions,
  type LiveCounterOptions,
  type LiveScheduler,
  useCountUp,
  useLiveActivity,
  useLiveElapsed,
} from './shared/use-live-counter.ts';
export { COUNT_UP_MS, countUpValue, msToNextSecond, wholeSecondsSince } from './shared/live-counter-clock.ts';
export { createLiveActivityHub, type LiveActivityFeed, type LiveActivityHub } from './shared/live-activity-feed.ts';
export {
  type QuoteSelectionLike,
  type QuoteSurfaceHandlers,
  quotableTranscriptSelectionText,
  useQuoteMenu,
} from './shared/quote-menu.tsx';
export { AtMarkedWords, type MarkedPlace } from './shared/at-marked-words.tsx';
export { ownMarks } from './shared/own-marks.ts';
export { deliverQuote, QuoteSource, type QuoteSourceOf, useQuoteSource } from './shared/quote-selection.tsx';
export {
  type ChatScroll,
  type ChatScrollSlot,
  chatScrollSlot,
  restorableTop,
  ScrollMemory,
  type ScrollMemoryStorage,
} from './scroll/scroll-memory.ts';
export { useRouteScrollMemory } from './scroll/use-route-scroll-memory.ts';
export { type ListPlaceSlot, useChatScrollSlot, useListPlaceSlot } from './scroll/chat-scroll.ts';
/** Follow-the-tail for a scroller whose content grows at the end (the chat transcript, a terminal capture). */
export * from './scroll/transcript-follow.ts';
export * from './scroll/use-stick-to-bottom.ts';
export { RECONNECTING_GRACE_MS } from './shared/reconnecting-grace.ts';
export * from './passkey/ceremony.ts';
export * from './passkey/own-words.ts';
export { browserDeviceName, defaultDeviceName, deviceNameSuffix } from './session/device-name.ts';

// ─── a member session to a publisher this browser is not paired with (Connections provides; not implemented yet) ───
// `setMemberCarriers` is deliberately NOT exported: only the shell's composition root (`main.tsx`) installs carriers.
export {
  DIRECT_MEMBER_DEADLINE_MS,
  type MemberCarriers,
  type MemberPublisher,
  type MemberPurpose,
  type MemberSocket,
  type MemberStep,
  memberCarriers,
  memberTunnelRequest,
  memberTunnelResponse,
  memberWalk,
  RELAY_MEMBER_DEADLINE_MS,
} from './connect/member.ts';

// ─── plugin loading (docs/plugin-loading.md): the Settings › Plugins page, drawn by Plugin Host's app half ───────────────
export { type PluginFacts, type PluginFactsView, usePluginFacts } from './loading/plugin-facts.ts';

// ─── plugin hooks (docs/code-plugins): what a half uses to show what a plugin supplied, never what it may do ───────────────
export { useHasProcessors, useSeenOnScreen } from './hooks/processor-gate.tsx';
export { ProcessedText } from './hooks/processed-text.tsx';
export { usePluginMenuItems } from './hooks/use-plugin-menu.ts';

// ─── the one "this machine is offline" line a settings page shows (the shell draws it over machine pages; a device page draws its own) ───
export { MachineOfflineLine, useMachineAway, useMachineBack } from './shell/settings-offline-line.tsx';
