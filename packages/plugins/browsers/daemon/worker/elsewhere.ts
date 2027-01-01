import { BLANK_PAGE_URL } from './protocol.ts';
import type {
  BROWSER_CLIPBOARD_CLEAR_WORKER_METHOD,
  BROWSER_CLIPBOARD_WORKER_METHOD,
} from '../pages/copy-contracts.ts';
import type { BROWSER_COPY_WORKER_METHODS } from '../pages/copy-contracts.ts';
import type { BROWSER_INPUT_WORKER_METHODS } from '../target/lib/contracts.ts';

/**
 * WHAT THIS PROGRAM DOES ON A COMPUTER THAT IS NOT THE DAEMON'S. There it runs as that computer's browser host (`--host`, host.ts) and the
 * daemon's requests come over a link, so what may be asked is decided HERE, on the computer it happens on, and not only by the daemon that asks.
 *
 * ONE table, every request by name. What is not in it is refused, a request that is added one day too. The main computer's own pages are
 * the program without `--host`: nothing of this holds for them.
 */

/** What the host sets for the worker it starts. Whatever the value, its being there means: the table below holds. */
export const ELSEWHERE_ENVIRONMENT = 'FY_BROWSER_WORKER_ELSEWHERE';

type Params = Readonly<Record<string, unknown>>;
/** The sentence a request is refused with, or nothing when it may go on. */
type Rule = (params: Params) => string | undefined;

type InputMethod = (typeof BROWSER_INPUT_WORKER_METHODS)[keyof typeof BROWSER_INPUT_WORKER_METHODS];
type CopyMethod =
  | (typeof BROWSER_COPY_WORKER_METHODS)['read']
  | typeof BROWSER_CLIPBOARD_WORKER_METHOD
  | typeof BROWSER_CLIPBOARD_CLEAR_WORKER_METHOD;

const FILES = 'Downloads, PDFs and uploads are not carried to or from a browser on another computer.';
const ADDRESS = 'A browser on another computer opens web addresses only (http or https).';
const UNKNOWN = 'The browser program on that computer does not do this.';

/** The protocol of an address, or nothing for what is none. */
function protocolOf(address: string): string | undefined {
  try {
    return new URL(address).protocol;
  } catch {
    return undefined;
  }
}

const allowed: Rule = () => undefined;
const files: Rule = () => FILES;
/** An address the daemon names: the web, or an empty page. None at all is an empty page too. */
const address: Rule = ({ url }) =>
  url === undefined || url === '' || url === BLANK_PAGE_URL
    ? undefined
    : typeof url === 'string' && ['http:', 'https:'].includes(protocolOf(url) ?? '')
      ? undefined
      : ADDRESS;

const TABLE = {
  navigate: address,
  newPage: address,
  closePage: allowed,
  location: allowed,
  back: allowed,
  forward: allowed,
  reload: allowed,
  click: allowed,
  type: allowed,
  pointer: allowed,
  dispatchInput: allowed,
  read: allowed,
  screenshot: allowed,
  evaluate: allowed,
  lifecycle: allowed,
  resize: allowed,
  startScreencast: allowed,
  stopScreencast: allowed,
  screencastPace: allowed,
  ackFrame: allowed,
  close: allowed,
  upload: files,
  download: files,
  pdf: files,
  copyRead: allowed,
  clipboardRead: allowed,
  clipboardClear: allowed,
  inputDocument: allowed,
  inputObserve: allowed,
  inputRefind: allowed,
  inputShot: allowed,
  inputType: allowed,
  inputText: allowed,
  inputProbe: allowed,
  inputArm: allowed,
  inputClear: allowed,
  pushNumberRead: allowed,
  captchaProbe: allowed,
  captchaInject: allowed,
} satisfies Record<InputMethod | CopyMethod, Rule> & Record<string, Rule>;

/** Every request the worker takes. The client sends nothing else and the worker's own switch knows nothing else, so a new one needs its row. */
export type WorkerMethod = keyof typeof TABLE;
export const WORKER_METHODS = Object.keys(TABLE) as readonly WorkerMethod[];

/** What a page may make by itself and go to: an office sign-in opens an empty popup and fills it afterwards. */
const PAGE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'about:', 'blob:', 'data:', 'chrome-error:']);
/** Chrome's own empty tab, which a person at that computer opens in a browser with a window. */
const EMPTY_TABS: readonly string[] = ['chrome://newtab/', 'chrome://new-tab-page/'];
/** What leads away from a page, ends it or only says where it is: these stay, whatever it shows. */
const LEAVES: ReadonlySet<WorkerMethod> = new Set<WorkerMethod>([
  'newPage',
  'navigate',
  'back',
  'closePage',
  'location',
  'resize',
  'stopScreencast',
  'screencastPace',
  'ackFrame',
  'close',
]);

const shown = (at: string): boolean => PAGE_PROTOCOLS.has(protocolOf(at) ?? '') || EMPTY_TABS.includes(at);

/** Why `method` is not done on this computer, or nothing. `at` is the address of the page it names, when it names an open one. */
export function refusedElsewhere(method: string, params: Params, at?: string): string | undefined {
  if (!Object.hasOwn(TABLE, method)) return UNKNOWN;
  const known = method as WorkerMethod;
  return (
    TABLE[known](params) ??
    (at === undefined || LEAVES.has(known) || shown(at)
      ? undefined
      : 'That page shows something that is not from the web, so nothing is read from it or done on it.')
  );
}
