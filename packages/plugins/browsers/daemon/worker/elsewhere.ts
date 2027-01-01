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

/**
 * WHOSE BROWSER IT IS, said by the worker that starts this program and by nobody over the link. `owner`: one of the owner's own browser
 * profiles on that computer. `under-a-yes`: a page a ferret opened under the owner's yes, in a profile made for it (under-yes.ts). What is
 * neither counts as the owner's: that list existed first, and a worker from before the other one says nothing.
 */
export const UNDER_A_YES = 'under-a-yes';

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
const NO_SECRETS =
  'Nothing that is saved in Ferretry goes to a page opened under a yes, and nothing is copied out of it in secret.';
const PLAIN_PAGES = 'A page opened under a yes is an ordinary one: no incognito page and no secured copy of its own.';
const NO_RIGHTS = 'A page opened under a yes is given no permissions.';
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

const secrets: Rule = () => NO_SECRETS;
const plainPage: Rule = params =>
  address(params) ?? (params.incognito === true || (params.secureContext ?? '') !== '' ? PLAIN_PAGES : undefined);
const withoutRights: Rule = ({ request }) =>
  (request as { readonly emulation?: { readonly permissions?: unknown } } | undefined)?.emulation?.permissions ===
  undefined
    ? undefined
    : NO_RIGHTS;
const both = (rule: Rule): readonly [Rule, Rule] => [rule, rule];

/** Each request with its two answers: for a profile of the owner's, and for a page under a yes. */
const TABLE = {
  navigate: both(address),
  newPage: [address, plainPage],
  closePage: both(allowed),
  location: both(allowed),
  back: both(allowed),
  forward: both(allowed),
  reload: both(allowed),
  click: both(allowed),
  type: both(allowed),
  pointer: both(allowed),
  dispatchInput: both(allowed),
  read: both(allowed),
  screenshot: both(allowed),
  evaluate: both(allowed),
  lifecycle: [allowed, withoutRights],
  resize: both(allowed),
  startScreencast: both(allowed),
  stopScreencast: both(allowed),
  screencastPace: both(allowed),
  ackFrame: both(allowed),
  close: both(allowed),
  upload: both(files),
  download: both(files),
  pdf: both(files),
  copyRead: [allowed, secrets],
  clipboardRead: [allowed, secrets],
  clipboardClear: [allowed, secrets],
  inputDocument: both(allowed),
  inputObserve: both(allowed),
  inputRefind: both(allowed),
  inputShot: both(allowed),
  inputType: [allowed, secrets],
  inputText: [allowed, secrets],
  inputProbe: [allowed, secrets],
  inputArm: [allowed, secrets],
  inputClear: [allowed, secrets],
  pushNumberRead: [allowed, secrets],
  captchaProbe: [allowed, secrets],
  captchaInject: [allowed, secrets],
} satisfies Record<InputMethod | CopyMethod, readonly [Rule, Rule]> & Record<string, readonly [Rule, Rule]>;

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

/**
 * Why `method` is not done on this computer, or nothing. `at` is the address of the page it names, when it names an open one; `road` is what
 * the host said ({@link UNDER_A_YES}).
 */
export function refusedElsewhere(method: string, params: Params, at?: string, road?: string): string | undefined {
  if (!Object.hasOwn(TABLE, method)) return UNKNOWN;
  const known = method as WorkerMethod;
  return (
    TABLE[known][road === UNDER_A_YES ? 1 : 0](params) ??
    (at === undefined || LEAVES.has(known) || shown(at)
      ? undefined
      : 'That page shows something that is not from the web, so nothing is read from it or done on it.')
  );
}
