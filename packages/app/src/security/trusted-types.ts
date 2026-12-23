/**
 * TRUSTED TYPES: the browser, not review, keeps markup out of the app's script sinks (docs/cross-daemon.md §2b).
 * Copied from today's PWA `lib/trusted-types.ts`: the shell owns the three policies because a browser refuses a
 * second policy of the same name, so plugin app halves (Conversation's code view and fy-render, Voice's speech
 * workers) take them from `@ferretry/app/ui` instead of making their own.
 *
 * `public/_headers` says `require-trusted-types-for 'script'` and names exactly three policies. From then
 * on Chromium refuses a plain string at every sink that can turn text into script — `innerHTML`, a
 * worker's script URL — and only a value one of these policies made is accepted. Before, the four
 * places the app writes raw markup were safe because a reviewer read them; now they are safe because
 * nothing else CAN write markup, and a fifth one added later fails in the browser instead of passing
 * review.
 *
 * The three policies, each the narrowest rule its one job allows:
 *
 * - `fy-highlight` makes the markup a code view shows from highlight.js output (or `escapeHtml`). It
 *   accepts a string only when every tag in it is `<span class="…">` or `</span>` and no other `<` or
 *   `>` is left: that is the whole shape highlight.js emits, because it escapes the source it
 *   tokenizes. Anything else is refused by the policy itself, and {@link trustedHighlight} escapes
 *   such a string first, so a broken highlighter shows its markup as text rather than running it.
 * - `fy-worker` makes the script URL of the app's own workers, and only three kinds exist: the signed service
 *   worker every registration names (`sw.verified.js`, with a machine label for a push registration),
 *   the on-device speech workers the build emits beside the app (`/assets/sherpa-worker-<hash>.js`,
 *   or its dev-server `/@fs` address), and Conversation's Durian worker (`/assets/durian-worker-<hash>.js`, or its dev-server `/@fs` address, which reads
 *   a message off the main thread so a slow parse can be stopped). A registration and a `new Worker` are script sinks to the browser, so
 *   without a policy neither could start at all.
 * - `fy-fragment` exists for ONE caller, the `fy-render` html fragment sanitizer
 *   (`components/fy-render-fragment.tsx`), and it is handed to DOMPurify as its parsing policy and
 *   to nothing else. DOMPurify has to parse an agent's markup into an inert document before it can
 *   remove anything, and that parse is itself a script sink. The policy does not judge the markup —
 *   it cannot, the sanitizer is the judge — so the value it makes never reaches a live sink: DOMPurify
 *   returns a sanitized DOM fragment, appended as nodes into a closed shadow root. A second caller
 *   would be a second unsanitized sink, which is why `fy-render-opt-in.test.ts` holds the importers
 *   of {@link fragmentParsingPolicy} at one.
 *
 * Where the browser has no Trusted Types (Safari, Firefox, the unit tests) both helpers return the
 * same string, checked by the same rules, so behaviour never forks on the engine.
 */

import { RELEASE_WORKER_FILE } from '../release/manifest.ts';

/**
 * Text as text, for the one fallback below (copied from today's `lib/highlight.ts`, whose highlighter is
 * Conversation's): a string that is not highlighter-shaped is shown as text rather than run.
 */
const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

interface TrustedTypePolicyLike {
  createHTML?(input: string): unknown;
  createScriptURL?(input: string): unknown;
}

/** The slice of `window.trustedTypes` this module uses. */
export interface TrustedTypePolicyFactoryLike {
  createPolicy(
    name: string,
    rules: { createHTML?: (input: string) => string; createScriptURL?: (input: string) => string },
  ): TrustedTypePolicyLike;
}

/** Every tag highlight.js writes. */
const HIGHLIGHT_TAG = /<span class="[A-Za-z0-9_ -]*">|<\/span>/gu;

/** Whether a string is markup highlight.js could have written: its spans and escaped text, nothing else. */
export const isHighlightMarkup = (html: string): boolean => !/[<>]/u.test(html.replace(HIGHLIGHT_TAG, ''));

/** The app's one signed worker file (`sw.verified.js`) under the app's base path, optionally labelled for one machine's push scope. */
const WORKER_SCRIPT = new RegExp(
  `^(?:/[A-Za-z0-9._-]+)*/${RELEASE_WORKER_FILE.replaceAll('.', '\\.')}(?:\\?machine=[^&#]*)?$`,
  'u',
);

/**
 * The speech workers (Voice's `app/worker/sherpa-worker.ts`, `google-worker.ts` and `opus-worker.ts`) as a release build emits them: Vite's content-hashed output. Nothing else under `/assets/` is a worker.
 */
const SPEECH_WORKER_SCRIPT = /^\/assets\/(?:sherpa|google|opus)-worker-[A-Za-z0-9_-]+\.js$/u;

/**
 * The address Vite's DEV server serves the same modules at. A plugin's folder is outside the app's root, so the dev
 * server names it by absolute path under `/@fs`: any checkout location is allowed, but only through plain path segments
 * (a `.worktrees` folder is fine; `.`, `..`, an empty segment or an escape is not) and only to those three files of
 * Voice's worker folder. This is a development allowance only: it is read behind `import.meta.env.DEV`, which Vite
 * replaces with `false` in a production build, so a release neither carries this pattern nor accepts such a URL.
 */
const DEV_SPEECH_WORKER_SCRIPT =
  /^\/@fs(?:\/(?!\.{1,2}(?:\/|$))(?:[A-Za-z0-9._ -]|%20)+)+\/packages\/plugins\/voice\/app\/worker\/(?:sherpa|google|opus)-worker\.ts\?worker_file&type=module$/u;

/**
 * Voice's microphone AudioWorklet (`plugins/voice/app/worker/mic-worklet.ts`): the ONE chunk the build emits under this name,
 * content-hashed (`/assets/mic-worklet-<hash>.js`), loaded by `audioWorklet.addModule()`. It widens the policy by exactly that file.
 */
const MIC_WORKLET_SCRIPT = /^\/assets\/mic-worklet-[A-Za-z0-9_-]+\.js$/u;

/** The dev server's address of the same file (same rules as {@link DEV_SPEECH_WORKER_SCRIPT}: plain path segments, that one file). */
const DEV_MIC_WORKLET_SCRIPT =
  /^\/@fs(?:\/(?!\.{1,2}(?:\/|$))(?:[A-Za-z0-9._ -]|%20)+)+\/packages\/plugins\/voice\/app\/worker\/mic-worklet\.ts\?worker_file&type=module$/u;

/** Whether a URL is the app's own microphone worklet script: the chunk the build emits, or (in development only) the dev server's address. */
export const isMicWorkletScriptUrl = (url: string): boolean =>
  MIC_WORKLET_SCRIPT.test(url) || (!!import.meta.env.DEV && DEV_MIC_WORKLET_SCRIPT.test(url));

/** Whether a URL is one of the app's own SPEECH worker scripts (not the service worker). */
export const isSpeechWorkerScriptUrl = (url: string): boolean =>
  SPEECH_WORKER_SCRIPT.test(url) || (!!import.meta.env.DEV && DEV_SPEECH_WORKER_SCRIPT.test(url));

/**
 * Conversation's Durian worker (`plugins/conversation/app/hypermedia/durian-worker.ts`, r12 H11): the ONE chunk the build
 * emits under this name, content-hashed (`/assets/durian-worker-<hash>.js`). Nothing else under `/assets/` is a worker,
 * and the pattern names no directory, query or prefix, so it widens the policy by exactly that file.
 */
const DURIAN_WORKER_SCRIPT = /^\/assets\/durian-worker-[A-Za-z0-9_-]+\.js$/u;

/**
 * Vite's exact worker URL for THIS checkout. Conversation's build plugin substitutes its own `?worker&url` import in
 * development only. A different checkout's URL is refused, even if it names the same file. Vite removes this DEV branch
 * in production, so the release policy still accepts only the content-hashed chunk above.
 * Whether a URL is the Durian worker's script: the chunk the build emits, or (in development only) the dev server's address.
 */
export const isDurianWorkerScriptUrl = (url: string): boolean =>
  DURIAN_WORKER_SCRIPT.test(url) || (!!import.meta.env.DEV && url === import.meta.env.FY_DURIAN_DEV_WORKER_URL);

/** Whether a URL is one of the app's own worker scripts: the service worker, a speech worker or the Durian worker. */
export const isWorkerScriptUrl = (url: string): boolean =>
  WORKER_SCRIPT.test(url) || isSpeechWorkerScriptUrl(url) || isDurianWorkerScriptUrl(url) || isMicWorkletScriptUrl(url);

export interface TrustedTypes {
  /** Highlighter output as a value `innerHTML` accepts; anything not highlighter-shaped is escaped first. */
  readonly html: (markup: string) => TrustedHTML | string;
  /** The app's own worker URL as a value a registration or a `new Worker` accepts. Throws for any other URL. */
  readonly scriptUrl: (url: string) => string;
}

const refuse = (what: string): never => {
  throw new TypeError(`refused by Trusted Types: ${what}`);
};

const checkedHtml = (input: string): string =>
  isHighlightMarkup(input) ? input : refuse('markup that is not highlighter output');
const checkedScriptUrl = (input: string): string =>
  isWorkerScriptUrl(input) ? input : refuse(`a worker script that is not the app's own (${input})`);

/** The two policies over one factory, or the same rules over plain strings where there is none. */
export const createTrustedTypes = (factory: TrustedTypePolicyFactoryLike | undefined): TrustedTypes => {
  const highlight = factory?.createPolicy('fy-highlight', { createHTML: checkedHtml });
  const worker = factory?.createPolicy('fy-worker', { createScriptURL: checkedScriptUrl });
  return {
    html: markup => {
      const safe = isHighlightMarkup(markup) ? markup : escapeHtml(markup);
      return highlight?.createHTML === undefined ? safe : (highlight.createHTML(safe) as TrustedHTML);
    },
    // A TrustedScriptURL stringifies to its URL, and every registration API takes one where it takes a
    // string, so it travels typed as the string it is.
    scriptUrl: url =>
      worker?.createScriptURL === undefined ? checkedScriptUrl(url) : (worker.createScriptURL(url) as string),
  };
};

let shared: TrustedTypes | undefined;

/**
 * The page's policies, created once: the browser refuses a second policy of the same name, so every
 * caller shares these.
 */
export const trustedTypes = (): TrustedTypes => {
  shared ??= createTrustedTypes((globalThis as { trustedTypes?: TrustedTypePolicyFactoryLike }).trustedTypes);
  return shared;
};

/** Highlighter output, ready for `dangerouslySetInnerHTML`. */
export const trustedHighlight = (markup: string): TrustedHTML | string => trustedTypes().html(markup);

/** The app's own worker URL, ready for `navigator.serviceWorker.register` or `new Worker`. */
export const trustedWorkerUrl = (url: string): string => trustedTypes().scriptUrl(url);

/** The slice of a policy DOMPurify's `TRUSTED_TYPES_POLICY` option reads. */
export interface FragmentParsingPolicy {
  createHTML(input: string): string;
  createScriptURL(input: string): string;
}

/** One policy per factory: a browser refuses a second policy of the same name. */
const fragmentPolicies = new WeakMap<TrustedTypePolicyFactoryLike, FragmentParsingPolicy>();

/**
 * The `fy-fragment` policy for DOMPurify's own parse, or `null` where the browser has no Trusted Types
 * (DOMPurify then parses the plain string, which nothing enforces there). Created once per factory:
 * a browser refuses a second policy of the same name. It makes NO script URL — DOMPurify asks for one only to
 * carry a sanitized `<script>`, and a fragment never keeps one.
 */
export const fragmentParsingPolicy = (
  factory: TrustedTypePolicyFactoryLike | undefined = (globalThis as { trustedTypes?: TrustedTypePolicyFactoryLike })
    .trustedTypes,
): FragmentParsingPolicy | null => {
  if (factory === undefined) return null;
  const known = fragmentPolicies.get(factory);
  if (known !== undefined) return known;
  const made = factory.createPolicy('fy-fragment', {
    createHTML: input => input,
    createScriptURL: () => refuse('a script URL inside an html fragment'),
  }) as unknown as FragmentParsingPolicy;
  fragmentPolicies.set(factory, made);
  return made;
};
