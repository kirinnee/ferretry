import type {
  BrowserDialogInfo,
  BrowserPageLifecycleReply,
  BrowserPageLifecycleRequest,
} from '../../contract/wire/page-lifecycle.ts';
import type { BrowserElementTarget, BrowserScreenshotFormat, BrowserTarget } from '../../contract/wire/target.ts';
import type {
  BrowserInputEvent,
  BrowserPageActionSnapshot,
  BrowserPageSnapshot,
  BrowserScreencastFrame,
  BrowserViewport,
} from '../../contract/wire/browser.ts';
import type { BrowserProxyStatus } from '../../contract/index.ts';
import type { BrowserCopyPort } from './copy-contracts.ts';
import type { BrowserInputFieldsPort } from '../target/lib/contracts.ts';
import type {
  BrowserClickOptions,
  BrowserReadOptions,
  BrowserScreenshotOptions,
  BrowserTypeOptions,
  BrowserUploadMode,
} from './page-acts.ts';
import type { PageScript } from '../../contract/wire/page-script.ts';
import type { WorkerStagedFile } from '../worker/protocol.ts';

/** What an act answers: the page list, and the dialog the acted page is waiting on, if it has one. */
export type BrowserPageActed = BrowserPageActionSnapshot & { readonly dialog?: BrowserDialogInfo };

import type { PointerAct } from './pointer-acts.ts';

/**
 * The machine's agent browser, seen from the daemon. One implementation drives a real browser worker;
 * the runtime that shares it between sessions depends only on this.
 *
 * EVERYTHING NAMES ITS PAGE. There is no active tab: an act, an input and a screencast each go to the
 * page they name, so a person on one tab and an agent on another never cross. Every action reports the
 * page it acted on as `actedPageId` (and as `activePageId`, the page the answer describes), with the
 * whole page list beside it.
 */
export interface BrowserAutomation extends BrowserInputFieldsPort, BrowserCopyPort {
  /** Resolves with an exit code when the driver dies on its own. Never rejects. */
  readonly unexpectedExit: Promise<number>;
  /** Synchronous notification when Chrome closes a page, independent of any request or snapshot. */
  onPageClosed?(listener: (pageId: string) => void): void;
  /** Synchronous notification that a page's title, address or icon may have moved; it carries none of them. */
  onPageChanged?(listener: (pageId: string) => void): void;
  /** Where this browser sends its traffic, when the owner chose a proxy: the address, never a credential. */
  readonly proxy?: BrowserProxyStatus;
  navigate(pageId: string, url: string): Promise<BrowserPageActed>;
  /** Clicks an element (a ref or a selector) or a point in the viewport. */
  click(pageId: string, target: BrowserTarget, options?: BrowserClickOptions): Promise<BrowserPageActed>;
  type(
    pageId: string,
    target: BrowserElementTarget,
    text: string,
    options?: BrowserTypeOptions,
  ): Promise<BrowserPageActed>;
  /** Hovers, drags, moves the mouse, presses keys, scrolls, selects, ticks, fills a form or highlights. */
  pointer(pageId: string, act: PointerAct): Promise<BrowserPageActed>;
  /**
   * The visible text (the default), the accessibility tree (`a11y`, YAML), or a `snapshot`: that tree
   * with a ref beside every element — of the page, or of one element of it.
   */
  read(pageId: string, options?: BrowserReadOptions): Promise<BrowserPageActed & { readonly text: string }>;
  screenshot(
    pageId: string,
    options?: BrowserScreenshotOptions,
  ): Promise<
    BrowserPageActed & {
      readonly screenshotBase64: string;
      readonly screenshotFormat?: BrowserScreenshotFormat;
    }
  >;
  /** Hands already-confined, absolute file paths to the page: into a file field (a dialog counts) or dropped on an element. */
  upload(
    pageId: string,
    target: BrowserElementTarget,
    paths: readonly string[],
    mode: BrowserUploadMode,
  ): Promise<BrowserPageActed>;
  /** The chosen (default: latest) download this page started, as a file the browser staged for the daemon to save. */
  download(pageId: string, downloadId?: string): Promise<BrowserPageActed & { readonly staged: WorkerStagedFile }>;
  /** Runs an agent's own script in an isolated world on the page, and answers what it returned, as text. */
  /** `scriptOrigin`: the origin of the world the script ran in, read before the agent's code; absent when unknown. */
  evaluate(
    pageId: string,
    script: PageScript,
  ): Promise<BrowserPageActed & { readonly text: string; readonly scriptOrigin?: string }>;
  /** The page printed to PDF and staged for the daemon to save; a visible-window browser refuses. */
  pdf(pageId: string): Promise<BrowserPageActed & { readonly staged: WorkerStagedFile }>;
  back(pageId: string): Promise<BrowserPageActed>;
  forward(pageId: string): Promise<BrowserPageActed>;
  reload(pageId: string): Promise<BrowserPageActed>;
  /** Every page, described from this one (or any page, when none is named). Acts on nothing. */
  location(pageId?: string): Promise<BrowserPageSnapshot>;
  /** A new page in its own window — in the shared agent profile, or in a throwaway incognito context. */
  newPage(options: {
    readonly url?: string;
    readonly incognito?: boolean;
    readonly secureContext?: string;
    readonly boundOrigin?: string;
  }): Promise<BrowserPageActed>;
  closePage(pageId: string): Promise<BrowserPageActed>;
  resize(pageId: string, viewport: BrowserViewport): Promise<BrowserPageActed>;
  /**
   * Answers a dialog, waits a moment for a condition, reads the console or network log, or emulates a
   * device — one request, one page. A dialog answer, a log read and an emulation never wait behind a
   * slow act on the page: a dialog is what such an act may be stuck on.
   */
  lifecycle(
    pageId: string,
    request: BrowserPageLifecycleRequest,
  ): Promise<BrowserPageActed & { readonly lifecycle: BrowserPageLifecycleReply }>;
  /**
   * Streams ONE page. Each page has its own stream; listeners of one never see another's frames. `stopped` is called when the page's
   * picture could not be started again and nothing more is tried by itself: the last frame is old until another arrives. A `resize`, or
   * another viewer joining, asks for it again. Called with a number, it says something else: every picture after this one is of the document with
   * that number. It is said once when a listener joins and then whenever the page shows another document, never twice for the same one.
   */
  startScreencast(
    pageId: string,
    viewport: BrowserViewport,
    listener: (frame: BrowserScreencastFrame) => void,
    stopped?: (document?: number) => void,
  ): Promise<void>;
  stopScreencast(pageId: string, listener: (frame: BrowserScreencastFrame) => void): Promise<void>;
  /**
   * The time between pictures one viewer of a page's stream wishes its cast to keep (33 to 200 ms). The page's cast keeps the quickest wish of
   * its viewers, changed at most once a second; a viewer that never says is counted at the ordinary 15 a second. A driver that cannot pace its
   * cast leaves this out. `crisp`: this viewer wishes every picture at the full pixels of its screen, also while the page moves; the cast does so
   * only when EVERY viewer wishes it, so nobody is sent the larger pictures for somebody else.
   */
  setScreencastPace?(
    pageId: string,
    listener: (frame: BrowserScreencastFrame) => void,
    castMs: number,
    crisp: boolean,
  ): void;
  /** A person's input. `document` is the number of the document it is for, when the screen says. */
  dispatchInput(pageId: string, input: BrowserInputEvent, document?: number): Promise<void>;
  close(): Promise<void>;
}
