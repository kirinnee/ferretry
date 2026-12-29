import { z } from 'zod';
import {
  type BROWSER_PROXY_SCHEMES,
  BrowserActorKindSchema,
  BrowserIdentityKeySchema,
  BROWSER_MAX_PAGE_ID_LENGTH,
  BrowserPageStateSchema,
  BrowserProfileKindSchema,
  type BrowserProxySettingSchema,
  BrowserProxyStatusSchema,
  SurfaceNameSchema,
} from '../wire.ts';
import {
  BROWSER_MAX_FIND_CHARS,
  BROWSER_MAX_HEIGHT,
  BROWSER_MAX_WIDTH,
  BROWSER_MIN_HEIGHT,
  BROWSER_MIN_WIDTH,
  BROWSER_MAX_SNAPSHOT_DEPTH,
  BrowserChallengeProviderSchema,
  BrowserCoordinateSchema,
  BrowserModifierSchema,
  BrowserMouseButtonSchema,
  BrowserReadModeSchema,
  BrowserRefSchema,
  BrowserScaleSchema,
  BrowserScreenshotFormatSchema,
  refineBrowserRead,
  refineBrowserScreenshot,
  refineBrowserTarget,
} from './target.ts';
import {
  BROWSER_MAX_SCROLL_TEXT_CHARS,
  BrowserMouseActionSchema,
  BrowserPressKeysSchema,
  BrowserScrollDeltaSchema,
  BrowserScrollPagesSchema,
  BrowserSelectValuesSchema,
  browserDragShape,
  browserFormFieldsOf,
  refineBrowserDrag,
  refineBrowserHighlight,
  refineBrowserMouse,
  refineBrowserScroll,
} from './pointer.ts';
import { InstantSchema, NonNegativeIntegerSchema } from '@ferretry/std';
import { SurfaceOpenerSchema } from './surface.ts';

export { BROWSER_MAX_HEIGHT, BROWSER_MAX_WIDTH, BROWSER_MIN_HEIGHT, BROWSER_MIN_WIDTH };

/** The lifecycle, the limits, the mode and the proxy setting are the contract's (`contract/wire.ts`). */
export {
  BROWSER_MAX_INSTANCES,
  BROWSER_MAX_MACHINE_PAGES,
  BROWSER_MAX_PAGE_ID_LENGTH,
  BROWSER_MAX_PAGES,
  BROWSER_PROXY_MAX_BYPASS,
  BROWSER_PROXY_SCHEMES,
  BrowserActorKindSchema,
  type BrowserLifecycle,
  BrowserLifecycleSchema,
  type BrowserMode,
  BrowserModeSchema,
  BrowserPageStateSchema,
  BrowserProfileKindSchema,
  type BrowserProxySetting,
  BrowserProxySettingSchema,
  type BrowserProxyStatus,
  BrowserProxyStatusSchema,
  browserProxyUrlProblem,
} from '../wire.ts';
export const BROWSER_MAX_SELECTOR_LENGTH = 4_096;
export const BROWSER_MAX_TEXT_LENGTH = 200_000;
export type BrowserActorKind = z.infer<typeof BrowserActorKindSchema>;
export type BrowserProfileKind = z.infer<typeof BrowserProfileKindSchema>;
export type BrowserPageState = z.infer<typeof BrowserPageStateSchema>;
export type BrowserProxyScheme = (typeof BROWSER_PROXY_SCHEMES)[number];
export type BrowserProxySettingInput = z.input<typeof BrowserProxySettingSchema>;

/** Who is asking the person on a page to prove they are human: kept beside the browser targets, which the input
 *  request reads too, and named here with the rest of the browser's schemas. */
export { type BrowserChallengeProvider, BrowserChallengeProviderSchema } from './target.ts';

/**
 * A page that appears to be showing a human check — a captcha or a "checking your browser" interstitial.
 * A HINT for the view, recognised from the page's address, title and frames: it can be absent while a
 * check is showing and present on a page that only embeds one. Ferretry never solves one — the view asks
 * the person to take the page over and solve it themselves.
 */
export const BrowserChallengeSchema = z.object({
  provider: BrowserChallengeProviderSchema,
});
export type BrowserChallenge = z.infer<typeof BrowserChallengeSchema>;

export const BrowserActivitySchema = z.enum([
  'start',
  'stop',
  'navigate',
  'click',
  'type',
  'read',
  'screenshot',
  'back',
  'forward',
  'reload',
  'new-page',
  'activate-page',
  'close-page',
  'resize',
  'pointer',
  'keyboard',
  'paste',
]);
export type BrowserActivity = z.infer<typeof BrowserActivitySchema>;

export const BrowserViewportSchema = z.object({
  width: z.number().int().min(BROWSER_MIN_WIDTH).max(BROWSER_MAX_WIDTH),
  height: z.number().int().min(BROWSER_MIN_HEIGHT).max(BROWSER_MAX_HEIGHT),
  scale: BrowserScaleSchema.optional(),
});
export type BrowserViewport = z.infer<typeof BrowserViewportSchema>;

export const BrowserScreencastFrameSchema = z.object({
  dataBase64: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  pageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH),
  /** The scale the pixels were drawn at (absent = 1): `width` and `height` stay in CSS pixels. */
  scale: BrowserScaleSchema.optional(),
  /** It shows what stands in a card field: a person may see it, a ferret not. */
  forPersons: z.boolean().optional(),
});
export type BrowserScreencastFrame = z.infer<typeof BrowserScreencastFrameSchema>;

export const BrowserInputEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('mouse'),
    type: z.enum(['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel']),
    x: z.number().finite(),
    y: z.number().finite(),
    button: z.enum(['none', 'left', 'middle', 'right', 'back', 'forward']).optional(),
    buttons: NonNegativeIntegerSchema.optional(),
    clickCount: NonNegativeIntegerSchema.optional(),
    deltaX: z.number().finite().optional(),
    deltaY: z.number().finite().optional(),
    modifiers: NonNegativeIntegerSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('key'),
    type: z.enum(['keyDown', 'keyUp']),
    key: z.string(),
    code: z.string(),
    text: z.string().optional(),
    unmodifiedText: z.string().optional(),
    windowsVirtualKeyCode: NonNegativeIntegerSchema.optional(),
    nativeVirtualKeyCode: NonNegativeIntegerSchema.optional(),
    modifiers: NonNegativeIntegerSchema.optional(),
    autoRepeat: z.boolean().optional(),
    isKeypad: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal('insertText'), text: z.string() }),
]);
export type BrowserInputEvent = z.infer<typeof BrowserInputEventSchema>;

export const BrowserLastActorSchema = z.object({
  kind: BrowserActorKindSchema,
  at: InstantSchema,
  action: BrowserActivitySchema,
});
export type BrowserLastActor = z.infer<typeof BrowserLastActorSchema>;

/** The most bytes of a page's tab icon, before base64. */
export const BROWSER_MAX_FAVICON_BYTES = 8192;
/** The longest a page's icon `data:` URL may be on the wire: its image, base64, and the prefix. */
export const BROWSER_MAX_FAVICON_URL_CHARS =
  'data:image/x-icon;base64,'.length + Math.ceil(BROWSER_MAX_FAVICON_BYTES / 3) * 4;
/** The only shape an icon URL may have: a raster image type and base64, so it can never carry markup or a script. */
const BROWSER_FAVICON_URL_PATTERN = /^data:image\/(?:png|x-icon|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export const BrowserPageSummarySchema = z.object({
  id: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH),
  url: z.url(),
  title: z.string(),
  /** The page's human name — `app` in `%browser:app` — when it was opened with one. */
  name: SurfaceNameSchema.optional(),
  /** Who opened it by name, as the daemon attests it. Absent for a page nobody opened by name. */
  openedBy: SurfaceOpenerSchema.optional(),
  /**
   * An INCOGNITO page: its own throwaway browser context — its own cookies and storage, nothing shared
   * with the machine's agent profile or with any other page — discarded when it closes or its session
   * ends. Explicit false attests the shared agent profile; absent means the context is unknown.
   */
  incognito: z.boolean().optional(),
  /** The page that opened this one, when it is a popup. */
  openerId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH).optional(),
  /** The browser identity whose Chrome holds the page (its own profile, sign-ins and proxy). Told by the daemon; absent only on a status that predates identities. */
  identity: BrowserIdentityKeySchema.optional(),
  /** The page appears to be asking the person to prove they are human. Absent when nothing was seen. */
  challenge: BrowserChallengeSchema.optional(),
  /**
   * The page's own tab icon as a `data:` URL the worker read from the page and checked byte by byte: PNG, ICO, JPEG or WebP,
   * at most 8 KiB, at most 256 px a side. It is never an SVG: a page's SVG icon reaches here only as a 32 px PNG the worker drew
   * from it. The pattern is the second lock: the viewer draws it in an `<img>`.
   * Shown to a person only: it is removed from everything a ferret reads, and a sealed value's cover is applied to what a ferret
   * is shown (its page is reduced to its origin and a withheld title), so a covered page's icon never reaches a ferret either.
   * A person's own view of a covered page is whole, exactly as the secure-copy design leaves every owner view. An icon the
   * answer's redaction would alter is left out of the answer rather than passed on changed.
   */
  favicon: z.string().max(BROWSER_MAX_FAVICON_URL_CHARS).regex(BROWSER_FAVICON_URL_PATTERN).optional(),
  /** Why the page has no icon here: it names none, it is too large, it is not a drawable type, or it could not be read. */
  faviconWhy: z.enum(['none', 'too-large', 'unsupported', 'unavailable']).optional(),
  /**
   * The session the page belongs to, and that session's display name — what a reader groups pages by
   * ("Hadi's browser": every page one agent opened, together). Each page has its own window; the
   * grouping is the session, not the window.
   */
  ownerSessionId: z.string().min(1).max(128).optional(),
  ownerName: z.string().min(1).max(128).optional(),
});
export type BrowserPageSummary = z.infer<typeof BrowserPageSummarySchema>;

export const BrowserPageSnapshotSchema = z
  .strictObject({
    url: z.url(),
    title: z.string(),
    pages: z.array(BrowserPageSummarySchema).min(1),
    activePageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH),
    pageState: BrowserPageStateSchema,
    pageError: z.string().optional(),
    canGoBack: z.boolean(),
    canGoForward: z.boolean(),
  })
  .superRefine((value, context) => {
    if (!value.pages.some(page => page.id === value.activePageId)) {
      context.addIssue({ code: 'custom', message: 'activePageId must name a page in pages', path: ['activePageId'] });
    }
    if (value.pageState === 'error' && value.pageError === undefined) {
      context.addIssue({ code: 'custom', message: 'pageError is required in the error state', path: ['pageError'] });
    }
    if (value.pageState !== 'error' && value.pageError !== undefined) {
      context.addIssue({ code: 'custom', message: 'pageError is valid only in the error state', path: ['pageError'] });
    }
  });
export type BrowserPageSnapshot = z.infer<typeof BrowserPageSnapshotSchema>;

/** The most downloads one act reports. */
export const BROWSER_MAX_DOWNLOAD_NOTICES = 20;

/**
 * A download the page started, as an act reports it: the id `browser.download` takes, the name the page
 * suggested (a leaf name, never a path), and its size once it has finished arriving.
 */
export const BrowserDownloadNoticeSchema = z.strictObject({
  id: z.string().regex(/^dl-[a-z0-9]{1,16}$/u),
  name: z.string().min(1).max(255),
  size: z.number().int().min(0).optional(),
  state: z.enum(['ready', 'downloading', 'failed']),
});
export type BrowserDownloadNotice = z.infer<typeof BrowserDownloadNoticeSchema>;

/** A document's host as a page reports it: lowercase, with a port when it has one. */
export const BrowserFieldHostSchema = z
  .string()
  .max(260)
  .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/u);

/** A fill-form act's identifier box: the field's place in the act and its document's host. */
export const BrowserIdentifierFieldSchema = z.strictObject({
  index: z.number().int().min(0).max(63),
  host: BrowserFieldHostSchema,
});
export type BrowserIdentifierField = z.infer<typeof BrowserIdentifierFieldSchema>;

/** A click on an element that showed exactly one email (an account chooser's tile): that email, and its document's host. */
export const BrowserClickedIdentitySchema = z.strictObject({
  host: BrowserFieldHostSchema,
  username: z.string().min(3).max(254),
});
export type BrowserClickedIdentity = z.infer<typeof BrowserClickedIdentitySchema>;

export const BrowserPageActionSnapshotSchema = BrowserPageSnapshotSchema.safeExtend({
  actedPageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH),
  /** Downloads the page started since the last act reported any. Absent when there are none. */
  downloads: z.array(BrowserDownloadNoticeSchema).max(BROWSER_MAX_DOWNLOAD_NOTICES).optional(),
  /** The act typed into a password field — a real secret never belongs in a tool call. */
  passwordField: z.literal(true).optional(),
  /**
   * A `type` act put text in an identifier field (an email or username box): the host of the document that field is
   * in. The daemon keeps what was typed as who this page is signing in (docs/input-requests.md, "Who is signing in").
   */
  identifierHost: BrowserFieldHostSchema.optional(),
  /** A fill-form act put text in these identifier boxes (never beside a password field). */
  identifierFields: z.array(BrowserIdentifierFieldSchema).min(1).max(64).optional(),
  /** A click chose this account tile. */
  clickedIdentity: BrowserClickedIdentitySchema.optional(),
});
export type BrowserPageActionSnapshot = z.infer<typeof BrowserPageActionSnapshotSchema>;

export const BrowserAgentPageSchema = z.object({
  pageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH),
  kind: z.literal('agent'),
  action: BrowserActivitySchema,
  at: InstantSchema,
});
export type BrowserAgentPage = z.infer<typeof BrowserAgentPageSchema>;

export const BrowserCapacitySchema = z.object({
  running: NonNegativeIntegerSchema,
  maximum: z.number().int().positive(),
});
export type BrowserCapacity = z.infer<typeof BrowserCapacitySchema>;

const BrowserStatusBaseShape = {
  sessionId: z.string().min(1),
  viewport: BrowserViewportSchema,
  viewers: NonNegativeIntegerSchema,
  persistentProfile: z.literal(true),
  profileKind: BrowserProfileKindSchema.optional(),
  profileSignedIn: z.boolean().optional(),
  idleTimeoutSeconds: NonNegativeIntegerSchema,
  idleDeadline: InstantSchema.optional(),
  startedAt: InstantSchema.optional(),
  agentPage: BrowserAgentPageSchema.optional(),
  lastActor: BrowserLastActorSchema.optional(),
  capacity: BrowserCapacitySchema,
  /** The proxy this running browser was started with. Absent: it goes direct. */
  proxy: BrowserProxyStatusSchema.optional(),
};

const RunningBrowserStatusSchema = BrowserPageSnapshotSchema.safeExtend({
  ...BrowserStatusBaseShape,
  state: z.literal('running'),
});

export const BrowserStatusSchema = z.union([
  z.object({ ...BrowserStatusBaseShape, state: z.literal('stopped'), pages: z.tuple([]) }),
  z.object({ ...BrowserStatusBaseShape, state: z.literal('starting'), pages: z.tuple([]) }),
  RunningBrowserStatusSchema,
  z.object({ ...BrowserStatusBaseShape, state: z.literal('running'), pages: z.tuple([]) }),
  z.object({
    ...BrowserStatusBaseShape,
    state: z.literal('stopping'),
    pages: z.array(BrowserPageSummarySchema),
  }),
  z.object({
    ...BrowserStatusBaseShape,
    state: z.literal('error'),
    pages: z.array(BrowserPageSummarySchema),
    error: z.string().min(1),
  }),
]);
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;

const BrowserSelectorSchema = z.string().min(1).max(BROWSER_MAX_SELECTOR_LENGTH);

/** The element an act names: a ref from a snapshot, or a selector. */
const BrowserTargetShape = {
  selector: BrowserSelectorSchema.optional(),
  ref: BrowserRefSchema.optional(),
};

export const BrowserActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start') }),
  z.strictObject({ action: z.literal('open'), url: z.url().optional() }),
  z.strictObject({ action: z.literal('stop') }),
  z.strictObject({ action: z.literal('navigate'), url: z.url() }),
  z
    .strictObject({
      action: z.literal('click'),
      ...BrowserTargetShape,
      x: BrowserCoordinateSchema.optional(),
      y: BrowserCoordinateSchema.optional(),
      button: BrowserMouseButtonSchema.optional(),
      double: z.literal(true).optional(),
      modifiers: z.array(BrowserModifierSchema).max(5).optional(),
    })
    .superRefine(refineBrowserTarget({ point: true, required: true })),
  z
    .strictObject({
      action: z.literal('type'),
      ...BrowserTargetShape,
      text: z.string().max(BROWSER_MAX_TEXT_LENGTH),
      /** Press Enter after the text. */
      submit: z.literal(true).optional(),
      /** One key at a time, for a field that reacts to each keystroke, instead of filling it at once. */
      slowly: z.literal(true).optional(),
    })
    .superRefine(refineBrowserTarget({ point: false, required: true })),
  z
    .strictObject({
      action: z.literal('read'),
      ...BrowserTargetShape,
      /**
       * `text` (the default) is the visible text; `a11y` is the accessibility tree as YAML; `snapshot` is
       * that tree with a ref beside every element, which every act accepts.
       */
      mode: BrowserReadModeSchema.optional(),
      /** `snapshot` only: just the lines that contain this text, each with its ref. */
      find: z.string().trim().min(1).max(BROWSER_MAX_FIND_CHARS).optional(),
      depth: z.number().int().min(1).max(BROWSER_MAX_SNAPSHOT_DEPTH).optional(),
      /** `snapshot` only: each element's box in the viewport, for a later act by point. */
      boxes: z.literal(true).optional(),
    })
    .superRefine(refineBrowserTarget({ point: false, required: false }))
    .superRefine(refineBrowserRead),
  z
    .strictObject({
      action: z.literal('screenshot'),
      ...BrowserTargetShape,
      fullPage: z.literal(true).optional(),
      format: BrowserScreenshotFormatSchema.optional(),
    })
    .superRefine(refineBrowserTarget({ point: false, required: false }))
    .superRefine(refineBrowserScreenshot),
  z
    .strictObject({
      action: z.literal('hover'),
      ...BrowserTargetShape,
      x: BrowserCoordinateSchema.optional(),
      y: BrowserCoordinateSchema.optional(),
    })
    .superRefine(refineBrowserTarget({ point: true, required: true })),
  z
    .strictObject({ action: z.literal('drag'), ...browserDragShape(BrowserSelectorSchema) })
    .superRefine(refineBrowserDrag),
  z
    .strictObject({
      action: z.literal('mouse'),
      mouseAction: BrowserMouseActionSchema,
      x: BrowserCoordinateSchema.optional(),
      y: BrowserCoordinateSchema.optional(),
      button: BrowserMouseButtonSchema.optional(),
      deltaX: BrowserScrollDeltaSchema.optional(),
      deltaY: BrowserScrollDeltaSchema.optional(),
    })
    .superRefine((value, context) => refineBrowserMouse({ ...value, action: value.mouseAction }, context)),
  z
    .strictObject({ action: z.literal('press'), keys: BrowserPressKeysSchema, ...BrowserTargetShape })
    .superRefine(refineBrowserTarget({ point: false, required: false })),
  z
    .strictObject({
      action: z.literal('scroll'),
      ...BrowserTargetShape,
      text: z.string().min(1).max(BROWSER_MAX_SCROLL_TEXT_CHARS).optional(),
      deltaX: BrowserScrollDeltaSchema.optional(),
      deltaY: BrowserScrollDeltaSchema.optional(),
      pages: BrowserScrollPagesSchema.optional(),
    })
    .superRefine(refineBrowserScroll),
  z
    .strictObject({ action: z.literal('select'), ...BrowserTargetShape, values: BrowserSelectValuesSchema })
    .superRefine(refineBrowserTarget({ point: false, required: true })),
  z
    .strictObject({ action: z.literal('check'), ...BrowserTargetShape, checked: z.boolean() })
    .superRefine(refineBrowserTarget({ point: false, required: true })),
  z.strictObject({ action: z.literal('fill-form'), fields: browserFormFieldsOf(BrowserSelectorSchema) }),
  z
    .strictObject({ action: z.literal('highlight'), ...BrowserTargetShape, clear: z.literal(true).optional() })
    .superRefine(refineBrowserHighlight),
  z.strictObject({ action: z.literal('back') }),
  z.strictObject({ action: z.literal('forward') }),
  z.strictObject({ action: z.literal('reload') }),
  z.strictObject({ action: z.literal('new-page'), url: z.url().optional(), incognito: z.literal(true).optional() }),
  z.strictObject({ action: z.literal('activate-page'), pageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH) }),
  z.strictObject({ action: z.literal('close-page'), pageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH) }),
  z.strictObject({
    action: z.literal('resize'),
    width: z.number().int().min(BROWSER_MIN_WIDTH).max(BROWSER_MAX_WIDTH),
    height: z.number().int().min(BROWSER_MIN_HEIGHT).max(BROWSER_MAX_HEIGHT),
    scale: BrowserScaleSchema.optional(),
  }),
  z.strictObject({ action: z.literal('human-activity'), kind: z.enum(['pointer', 'keyboard', 'paste']) }),
]);
export type BrowserAction = z.infer<typeof BrowserActionSchema>;

/**
 * THE ONE VIEWER A SCREEN IS. The DAEMON mints a random id when a display stream attaches and tells the stream it is
 * (`BrowserStreamHelloSchema`, a text frame sent as it opens); the screen then sends it as this query parameter on its
 * status reads and toolbar acts, so the page it shows is its own: switching tabs in one pane moves no other pane. The id
 * is only ever the daemon's to give and is bound to the caller whose stream it is, so another caller presenting it is
 * refused like an id nobody holds. It lives exactly as long as its stream; a call that sends none is the session's own
 * view (`fy browser`, a screen whose stream is not up yet).
 */
export const BROWSER_VIEWER_QUERY = 'viewer';
export const BROWSER_MAX_VIEWER_ID_LENGTH = 64;
/** Letters, digits, `-` and `_` only: the id is a key in the daemon's memory and never a path or a command. */
export const BrowserViewerIdSchema = z
  .string()
  .min(1)
  .max(BROWSER_MAX_VIEWER_ID_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/u);

/** One of the two text frames the daemon sends down a display stream: who this stream is, for the calls that name its screen. */
export const BrowserStreamHelloSchema = z.object({ viewer: BrowserViewerIdSchema }).strict();
export type BrowserStreamHello = z.infer<typeof BrowserStreamHelloSchema>;

/**
 * The other text frame: this page's live picture stopped and is not asked for again by itself. The last picture is old from here on, until
 * the next one arrives (that is the only thing that ends it) — a resize of the page asks for it again. The page and the fact, nothing else.
 *
 * With `document` it says why: the page holds ANOTHER DOCUMENT now, and this is its number. Whatever picture stands is of the one before, and
 * the next one is on its way by itself. It is also the first thing said of a page a screen comes to. Every input made over a later picture
 * names the number (`document`, beside `pageId`), so each goes to the document it was made for. An app that does
 * not know the member takes the whole frame for none of its business.
 */
export const BrowserStreamPictureStoppedSchema = z
  .object({
    pictureStopped: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH),
    document: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    /** Said to a ferret alone: why its view stands still, in one sentence. The next picture comes by itself. */
    why: z.string().min(1).max(200).optional(),
  })
  .strict();
export type BrowserStreamPictureStopped = z.infer<typeof BrowserStreamPictureStoppedSchema>;

const BrowserResultPageSchema = BrowserPageSnapshotSchema.safeExtend({
  actedPageId: z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH).optional(),
  downloads: z.array(BrowserDownloadNoticeSchema).max(BROWSER_MAX_DOWNLOAD_NOTICES).optional(),
  passwordField: z.literal(true).optional(),
  identifierHost: BrowserFieldHostSchema.optional(),
  identifierFields: z.array(BrowserIdentifierFieldSchema).min(1).max(64).optional(),
  clickedIdentity: BrowserClickedIdentitySchema.optional(),
});

/** Actual action responses carry status plus an optional shape-specific result. */
export const BrowserActionResultSchema = z.union([
  z.strictObject({
    status: RunningBrowserStatusSchema,
    result: BrowserResultPageSchema.safeExtend({ text: z.string() }),
  }),
  z.strictObject({
    status: RunningBrowserStatusSchema,
    result: BrowserResultPageSchema.safeExtend({
      screenshotBase64: z.string().min(1),
      screenshotFormat: BrowserScreenshotFormatSchema,
    }),
  }),
  z.strictObject({ status: RunningBrowserStatusSchema, result: BrowserResultPageSchema }),
  z.strictObject({ status: BrowserStatusSchema }),
]);
export type BrowserActionResult = z.infer<typeof BrowserActionResultSchema>;

export const BrowserErrorCodeSchema = z.enum([
  'bad_request',
  'not_found',
  'forbidden',
  'capacity',
  'not_running',
  'profile_busy',
  'login_window_open',
  'launch_failed',
  'upstream_failed',
]);
export type BrowserErrorCode = z.infer<typeof BrowserErrorCodeSchema>;

/**
 * The code a PERSON's refused launch carries when this computer has no Chrome program (same words, same 503 as `launch_failed`), so the
 * panel can offer the way to get one. An older app does not know it and shows the message as it always did.
 */
export const BROWSER_NO_CHROME_CODE = 'no_chrome';
