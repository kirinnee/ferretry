/**
 * The Ferretry tools as an MCP server shows them.
 *
 * Every input schema is plain JSON Schema written out by hand, because 5.0's zod inputs carry no `.describe()` and
 * `z.toJSONSchema` alone would lose every field's words. The daemon validates the call again against the tool's own
 * zod input, so these only have to describe the inputs well enough for a model to fill them in; the parity test pins
 * the property names of each row to its zod input, so a tool whose input changed fails there.
 *
 * LIMITS ARE LITERALS. The mcp manifest does not consume the terminals, browsers, vault or lessons contracts, so this
 * half may not import them (`contract-consumes`); `tools-limits.test.ts` pins each number to its owner's constant.
 */

import { ADDED_BRIDGE_TOOLS } from './added-bridges.ts';

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /**
   * The package that owns the tool, set only on a tool a package can be turned off under (Board's, with the `work`
   * switch): it is listed only while the daemon's plugin inventory says that package is on.
   */
  readonly plugin?: string;
}

/** The input card's reference as the owner and ferret write it: core-asks' `askReference('A<n>')`, pinned by `tools-limits.test.ts`. */
const INPUT_CARD = '^A<n>';
const INPUT_CARD_EXAMPLE = '^A7';

/** Terminals' `AGENT_TOOL_MAX_READ_LINES`. */
const AGENT_TOOL_MAX_READ_LINES = 2_000;
/** Terminals' `AGENT_TOOL_MAX_WAIT_MS`: the longest one call to the daemon waits. */
export const AGENT_TOOL_MAX_WAIT_MS = 25_000;
/** Terminals' `AGENT_TOOL_DEFAULT_WAIT_MS`. */
export const AGENT_TOOL_DEFAULT_WAIT_MS = 10_000;
/** The longest a wait may last in all: this server asks the daemon in slices of {@link AGENT_TOOL_MAX_WAIT_MS}. */
export const AGENT_TOOL_MAX_TOTAL_WAIT_MS = 120_000;
/** Terminals' `TERMINAL_KEYS`. */
const TERMINAL_KEYS = [
  'enter',
  'tab',
  'escape',
  'backspace',
  'delete',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'page-up',
  'page-down',
  'ctrl-a',
  'ctrl-c',
  'ctrl-d',
  'ctrl-e',
  'ctrl-k',
  'ctrl-l',
  'ctrl-r',
  'ctrl-u',
  'ctrl-w',
  'ctrl-z',
] as const;
/** Lessons' `LESSON_RULE_MAX_CHARS`. */
const LESSON_RULE_MAX_CHARS = 500;
/** Browsers' `BROWSER_CONSOLE_LEVELS`. */
const BROWSER_CONSOLE_LEVELS = ['error', 'warning', 'info', 'log', 'debug'] as const;
/** Browsers' `BROWSER_CPU_THROTTLE_MAX`. */
const BROWSER_CPU_THROTTLE_MAX = 20;
/** Browsers' `BROWSER_EMULATED_PERMISSIONS`. */
const BROWSER_EMULATED_PERMISSIONS = [
  'geolocation',
  'notifications',
  'midi',
  'clipboard-write',
  'accelerometer',
  'gyroscope',
  'magnetometer',
  'background-sync',
] as const;
/** Browsers' `BROWSER_RESOURCE_TYPES`. */
const BROWSER_RESOURCE_TYPES = [
  'document',
  'stylesheet',
  'image',
  'media',
  'font',
  'script',
  'texttrack',
  'xhr',
  'fetch',
  'eventsource',
  'websocket',
  'manifest',
  'other',
] as const;
/** Vault's `INPUT_MAX_EXPIRY_SECONDS`, `INPUT_MAX_FIELDS` and `INPUT_PROMPT_MAX_LENGTH`. */
const INPUT_MAX_EXPIRY_SECONDS = 3_600;
const INPUT_MAX_FIELDS = 4;
const INPUT_PROMPT_MAX_LENGTH = 280;
/** Accounts' `LOGIN_RECIPE_MAX_LENGTH` and its proposal reason's limit. */
const LOGIN_RECIPE_MAX_LENGTH = 4_000;
const LOGIN_PROPOSAL_WHY_MAX_LENGTH = 280;
/** Accounts' `IDENTITY_KEY_PATTERN` (a browser identity's key, as Browsers spells it); `tools-limits.test.ts` pins it. */
const IDENTITY_KEY_PATTERN = '^[a-z][a-z0-9-]{0,31}$';

const NAME = {
  type: 'string',
  description: 'The name, like %terminal:dev or %browser:app, or a listed id.',
};
const NEW_NAME = {
  type: 'string',
  pattern: '^[a-z][a-z0-9-]{0,31}$',
  description: 'A short name you choose, e.g. "dev" or "app".',
};
const ASK_OWNER = {
  type: ['boolean', 'string'],
  description:
    'Hand it to the owner now: their tab opens on it. true, or one plain sentence saying what to do there. Never a secret.',
};
const ASK_MESSAGE = {
  type: 'string',
  description: 'A short plain sentence saying exactly what the owner should do there. Never a secret.',
};
const URL = { type: 'string', description: 'An http or https URL.' };
const SELECTOR = { type: 'string', description: 'A CSS or Playwright selector, e.g. "button[type=submit]".' };
const REF = {
  type: 'string',
  description: 'A ref from browser_read "snapshot", e.g. "e12"; or selector.',
};
const COORDINATE = { type: 'number', minimum: 0, description: 'Viewport CSS pixels.' };
const INPUT_PROMPT = {
  type: 'string',
  maxLength: INPUT_PROMPT_MAX_LENGTH,
  description: 'What it is for. Never a secret.',
};
const SENSITIVITY = { type: 'string', enum: ['secret', 'code', 'private', 'plain'] };
/** A push approval: no prompt, nothing typed; the daemon reads the number, never the ferret. */
const PUSH = { type: 'boolean', description: 'Approve on your phone (tap Yes/number): no prompt. Wait: pa_ id.' };
const INPUT_OPTIONS = {
  submit: {
    type: 'string',
    enum: ['agent', 'offer-owner', 'owner-default'],
    description: 'Who presses Enter; the input offers it by default.',
  },
  expiresInSeconds: {
    type: 'integer',
    minimum: 30,
    maximum: INPUT_MAX_EXPIRY_SECONDS,
  },
  blocking: { type: 'boolean', description: 'Ping the owner.' },
  chain: { type: 'string', description: 'The input this login step follows, like A7.' },
  secretHint: {
    type: 'string',
    description: 'Account you expect, by handle (SUDO_STUDIO_BOX): a hint only, the owner still taps.',
  },
};

const object = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length === 0 ? {} : { required }),
  additionalProperties: false,
});

/** The tools, each with the wire tool it is. */
const TERMINAL_AND_BROWSER_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'terminal_list',
    description: 'List the terminals open in your session, by name.',
    inputSchema: object({}),
  },
  {
    name: 'terminal_open',
    description:
      'Open a terminal (a shell) with a name, optionally in a folder, running a command. The person sees it as a tab named %terminal:<name>.',
    inputSchema: object(
      {
        name: NEW_NAME,
        folder: { type: 'string', description: 'Where it starts: absolute, or relative to your working folder.' },
        command: { type: 'string', description: 'A command to run in it, e.g. "bun dev".' },
        askOwner: ASK_OWNER,
      },
      ['name'],
    ),
  },
  {
    name: 'terminal_send',
    description: 'Type text into a terminal, then press keys. A newline in the text is Enter.',
    inputSchema: object(
      {
        name: NAME,
        text: { type: 'string', description: 'Text to type.' },
        keys: {
          type: 'array',
          items: { type: 'string', enum: [...TERMINAL_KEYS] },
          description: 'Keys to press after the text.',
        },
      },
      ['name'],
    ),
  },
  {
    name: 'terminal_read',
    description: 'Read the last lines a terminal shows.',
    inputSchema: object({ name: NAME, lines: { type: 'integer', minimum: 1, maximum: AGENT_TOOL_MAX_READ_LINES } }, [
      'name',
    ]),
  },
  {
    name: 'terminal_wait',
    description: 'Wait for "text" to appear, or the running command to end ("exit": true).',
    inputSchema: object(
      {
        name: NAME,
        text: { type: 'string' },
        exit: { type: 'boolean' },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: AGENT_TOOL_MAX_TOTAL_WAIT_MS,
          description: `How long to wait; ${String(AGENT_TOOL_DEFAULT_WAIT_MS)} by default.`,
        },
      },
      ['name'],
    ),
  },
  {
    name: 'terminal_close',
    description: 'Close a terminal, ending its shell.',
    inputSchema: object({ name: NAME }, ['name']),
  },
  {
    name: 'terminal_ask_owner',
    description:
      'Hand a terminal to the owner to act in it (a password, a code, "press Enter"): their tab comes forward ("Your turn here"). Then wait and read it.',
    inputSchema: object({ name: NAME, message: ASK_MESSAGE }, ['name']),
  },
  {
    name: 'terminal_request_input',
    description: `Ask the owner to type ONE value into a terminal as an input: secret (a password; ALWAYS for sudo), code (a 2FA, email, SMS or device code; typed for you, never shown to you), private (shows, not one-time) or plain (you see it). Returns ${INPUT_CARD}; then input_wait.`,
    inputSchema: object(
      {
        name: NAME,
        prompt: INPUT_PROMPT,
        sensitivity: SENSITIVITY,
        label: { type: 'string' },
        push: PUSH,
        ...INPUT_OPTIONS,
      },
      ['name'],
    ),
  },
  {
    name: 'secret_request',
    description: `Ask the owner for secrets they TYPE, all in ONE request (up to 12 rows): know you need several (a token, a key, a password)? Ask ALL of them here, never one request each. A secret row names the secret (and a scope: machine, project or ferret); the owner types it, it goes straight to the Vault, you are never shown it but can use it as \${secret:NAME}. An empty row is "not given". Add ordinary rows (text, yesno, one) for plain answers you may read. Returns ${INPUT_CARD}; then input_wait.`,
    inputSchema: object(
      {
        prompt: INPUT_PROMPT,
        rows: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: object(
            {
              id: { type: 'string', description: 'A short lowercase word, unique on the request.' },
              kind: { type: 'string', enum: ['secret', 'text', 'yesno', 'one'] },
              name: { type: 'string', description: 'secret: the secret NAME (A-Z, 0-9, _).' },
              scope: {
                type: 'string',
                enum: ['machine', 'project', 'ferret'],
                description: 'secret: where it applies; none = your project, else the machine.',
              },
              why: { type: 'string', description: 'secret: one line, what it is for.' },
              label: { type: 'string', description: 'text, yesno, one: the question.' },
              options: { type: 'array', items: { type: 'string' }, description: 'one: 2 to 12 choices.' },
            },
            ['id', 'kind'],
          ),
        },
        expiresInSeconds: INPUT_OPTIONS.expiresInSeconds,
      },
      ['prompt', 'rows'],
    ),
  },
  {
    name: 'input_wait',
    description: `Wait for the owner to answer your input (${INPUT_CARD}): where it stands, then the screen with the value masked. Never the value.`,
    inputSchema: object(
      {
        id: { type: 'string', description: `The input, like ${INPUT_CARD_EXAMPLE}, or a pa_ id.` },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: AGENT_TOOL_MAX_WAIT_MS,
          description: 'How long to wait in this call; call again to keep waiting.',
        },
      },
      ['id'],
    ),
  },
  {
    name: 'account_hint',
    description:
      "Before a sign-in: the owner's sign-ins for a page or site (id, account, method, username, recipe). Never a value.",
    inputSchema: object({ name: NAME, site: { type: 'string', description: 'Or a host or URL.' } }),
  },
  {
    name: 'sign_in',
    description:
      'Sign in to a site or a tool by name. You never name or see a username or password. Answers: signed in (account, profile), waiting on the owner (request id), or stopped (login, step, why). 10 calls an hour.',
    inputSchema: object({
      site: { type: 'string', description: 'A host like github.com, or a URL.' },
      tool: { type: 'string', description: 'Or the program at a prompt, like sudo or gh.' },
      terminal: {
        type: 'string',
        description:
          'With a tool that signs in with a device code (aws, gcloud, az): the terminal it runs in. Its code goes to the owner, never to you.',
      },
      words: {
        type: 'string',
        maxLength: 80,
        description:
          'Optional: a word or two like "work" to choose among accounts that are on. The owner\'s own default always wins.',
      },
    }),
  },
  {
    name: 'account_propose',
    description:
      'After a sign-in, propose its recipe (Markdown steps, no values; [[ID]] names another account) and/or name the browser identity it lives in (saved for the owner to decide later). The owner decides.',
    inputSchema: object(
      {
        signIn: { type: 'string', description: 'Its id from account_hint, like si_3f2a….' },
        recipe: { type: 'string', maxLength: LOGIN_RECIPE_MAX_LENGTH, description: 'The whole new recipe.' },
        hosts: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', maxLength: 300 },
          description:
            'The exact origins (scheme, host, port, like https://accounts.google.com) the recipe may run on. A host the recipe is not bound to yet waits for the owner; it is never applied at once.',
        },
        identity: {
          type: 'string',
          pattern: IDENTITY_KEY_PATTERN,
          description:
            'Also say this sign-in is live in this browser identity (a short key like work). Saved for the owner to decide later; it changes nothing now.',
        },
        why: { type: 'string', maxLength: LOGIN_PROPOSAL_WHY_MAX_LENGTH, description: 'One line: what changed.' },
      },
      ['signIn', 'why'],
    ),
  },
  {
    name: 'change_password',
    description:
      "Ask the owner to change an account's password on its website (one yes). You never see the old or the new password. Answers: waiting on the owner (request id; wait with input_wait, then call again), changed, or stopped (why). 10 calls an hour.",
    inputSchema: object(
      {
        account: { type: 'string', maxLength: 128, description: "The account's label or id." },
        site: {
          type: 'string',
          maxLength: 253,
          description: 'Only when the account signs in at several sites: the host.',
        },
      },
      ['account'],
    ),
  },
  {
    name: 'browser_list',
    description: 'List the browser pages open in your session, by name.',
    inputSchema: object({}),
  },
  {
    name: 'browser_open',
    description:
      'Open a named browser page, optionally at a URL. The person sees it live as %browser:<name>. Pages share this machine’s agent sign-ins; "incognito": true gives a throwaway one; "identity" opens it in another browser identity’s own Chrome (its own sign-ins and cookies), the built-in "agent" when omitted.',
    inputSchema: object(
      {
        name: NEW_NAME,
        url: URL,
        incognito: {
          type: 'boolean',
          description: 'A private page: its own cookies and storage, discarded when it closes.',
        },
        identity: {
          type: 'string',
          pattern: '^[a-z][a-z0-9-]{0,31}$',
          description:
            'The browser identity to open it in: its own profile, sign-ins and proxy. browser_list shows each page’s identity.',
        },
        askOwner: ASK_OWNER,
      },
      ['name'],
    ),
  },
  {
    name: 'browser_navigate',
    description: 'Load a URL in a page, or go back, forward or reload.',
    inputSchema: object({ name: NAME, url: URL, history: { type: 'string', enum: ['back', 'forward', 'reload'] } }, [
      'name',
    ]),
  },
  {
    name: 'browser_click',
    description: 'Click an element (ref or selector), or a point (x, y) for a canvas or map.',
    inputSchema: object(
      {
        name: NAME,
        ref: REF,
        selector: SELECTOR,
        x: COORDINATE,
        y: COORDINATE,
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        double: { type: 'boolean' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift'] },
        },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_type',
    description:
      'Fill a field (ref or selector), replacing its text. submit presses Enter after; slowly types key by key. Never a secret.',
    inputSchema: object(
      {
        name: NAME,
        ref: REF,
        selector: SELECTOR,
        text: { type: 'string' },
        submit: { type: 'boolean' },
        slowly: { type: 'boolean' },
      },
      ['name', 'text'],
    ),
  },
  {
    name: 'browser_read',
    description:
      'Read a page: visible text, or mode "snapshot" (use it first): the accessibility tree with a ref per element for other tools. find: only lines with that text.',
    inputSchema: object(
      {
        name: NAME,
        mode: { type: 'string', enum: ['text', 'a11y', 'snapshot'] },
        ref: REF,
        selector: SELECTOR,
        find: { type: 'string' },
        depth: { type: 'integer', minimum: 1 },
        boxes: { type: 'boolean', description: 'Add each element’s viewport box, for a click by x, y.' },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_screenshot',
    description: 'Take a screenshot of a page, the full page, or one element (ref or selector).',
    inputSchema: object(
      {
        name: NAME,
        ref: REF,
        selector: SELECTOR,
        fullPage: { type: 'boolean' },
        format: { type: 'string', enum: ['png', 'jpeg'] },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_dialog',
    description:
      'Answer the dialog (alert, confirm, prompt, beforeunload) a page waits on; a browser result says when one is open. Dismissed after 30 s unanswered. promptText answers a prompt.',
    inputSchema: object(
      { name: NAME, action: { type: 'string', enum: ['accept', 'dismiss'] }, promptText: { type: 'string' } },
      ['name', 'action'],
    ),
  },
  {
    name: 'browser_tabs',
    description:
      'list: your pages and the popups they opened (available: false means not yours). adopt: name a popup (id from the list) to use it. Never switches the person’s tab.',
    inputSchema: object(
      {
        action: { type: 'string', enum: ['list', 'adopt'] },
        id: { type: 'string', description: 'adopt: the popup’s id from the list.' },
        as: NEW_NAME,
      },
      ['action'],
    ),
  },
  {
    name: 'browser_wait_for',
    description:
      'Wait for one thing: an element (ref or selector, with state), text, textGone, url (part of the address), load, or time (ms). Says if it happened in time.',
    inputSchema: object(
      {
        name: NAME,
        ref: REF,
        selector: SELECTOR,
        state: {
          type: 'string',
          enum: ['visible', 'hidden', 'attached', 'detached'],
          description: 'visible by default.',
        },
        text: { type: 'string' },
        textGone: { type: 'string' },
        url: { type: 'string' },
        load: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'] },
        time: { type: 'integer', minimum: 1, maximum: AGENT_TOOL_MAX_WAIT_MS },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: AGENT_TOOL_MAX_TOTAL_WAIT_MS,
          description: `How long to wait; ${String(AGENT_TOOL_DEFAULT_WAIT_MS)} by default.`,
        },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_console',
    description:
      'The page’s recent console messages and errors, numbered. level: this level and worse. since: only entries after that number.',
    inputSchema: object(
      {
        name: NAME,
        level: { type: 'string', enum: BROWSER_CONSOLE_LEVELS },
        since: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: '100 by default.' },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_network',
    description:
      'list: recent requests with ids. get: one by id, with safe response headers and a text body. Cookies and credentials are never shown.',
    inputSchema: object(
      {
        name: NAME,
        action: { type: 'string', enum: ['list', 'get'] },
        id: { type: 'string', pattern: '^r\\d{1,9}$', description: 'get: a request id, e.g. "r12".' },
        filter: { type: 'string', description: 'list: only URLs containing this.' },
        types: {
          type: 'array',
          items: { type: 'string', enum: BROWSER_RESOURCE_TYPES },
          description: 'list: only these kinds.',
        },
      },
      ['name', 'action'],
    ),
  },
  {
    name: 'browser_emulate',
    description: 'Make a page act like another device or setting; reset undoes it. Never the user agent.',
    inputSchema: object(
      {
        name: NAME,
        viewport: object({ width: { type: 'integer', minimum: 320 }, height: { type: 'integer', minimum: 240 } }, [
          'width',
          'height',
        ]),
        media: object({
          colorScheme: { type: 'string', enum: ['light', 'dark', 'no-preference'] },
          reducedMotion: { type: 'string', enum: ['reduce', 'no-preference'] },
          forcedColors: { type: 'string', enum: ['active', 'none'] },
          contrast: { type: 'string', enum: ['more', 'less', 'custom', 'no-preference'] },
          print: { type: 'boolean', description: 'As for print.' },
        }),
        geolocation: object(
          { latitude: { type: 'number' }, longitude: { type: 'number' }, accuracy: { type: 'number' } },
          ['latitude', 'longitude'],
        ),
        locale: { type: 'string', description: 'e.g. "en-US".' },
        timezone: { type: 'string', description: 'e.g. "Europe/Berlin".' },
        cpuThrottle: { type: 'number', minimum: 1, maximum: BROWSER_CPU_THROTTLE_MAX, description: '1 is none.' },
        network: object({
          offline: { type: 'boolean' },
          latency: { type: 'integer', minimum: 0, description: 'Added ms.' },
          throughput: { type: 'integer', minimum: 1, description: 'kbit/s.' },
        }),
        permissions: { type: 'array', items: { type: 'string', enum: BROWSER_EMULATED_PERMISSIONS } },
        reset: { type: 'boolean' },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_upload',
    description:
      'Give a page files: a file input or its picker (ref or selector). files: paths in your working folder, or {"attachment": "att_…"}. mode "drop": onto a dropzone. Needs the files switch.',
    inputSchema: object(
      {
        name: NAME,
        ref: REF,
        selector: SELECTOR,
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            anyOf: [
              { type: 'string', maxLength: 1024 },
              { type: 'object', properties: { attachment: { type: 'string' } }, required: ['attachment'] },
            ],
          },
        },
        mode: { type: 'string', enum: ['input', 'drop'] },
      },
      ['name', 'files'],
    ),
  },
  {
    name: 'browser_download',
    description:
      'Save a file the page downloaded (a result says "a download started … id dl-1") into your working folder as downloads/<name>, or saveAs. Needs the files switch.',
    inputSchema: object(
      {
        name: NAME,
        id: { type: 'string', description: 'The download id from the result, e.g. "dl-1"; the latest when absent.' },
        saveAs: { type: 'string', maxLength: 1024, description: 'A path inside your working folder.' },
        overwrite: { type: 'boolean' },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_pdf',
    description:
      'Print the page to a PDF in your working folder (downloads/<title>.pdf, or saveAs). Needs headless mode and the files switch.',
    inputSchema: object(
      {
        name: NAME,
        saveAs: { type: 'string', maxLength: 1024, description: 'A path inside your working folder.' },
        overwrite: { type: 'boolean' },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_hover',
    description: 'Move the pointer over an element (ref or selector) or a point (x, y): menus, tooltips, hover states.',
    inputSchema: object({ name: NAME, ref: REF, selector: SELECTOR, x: COORDINATE, y: COORDINATE }, ['name']),
  },
  {
    name: 'browser_drag',
    description:
      'Drag between elements (fromRef/fromSelector to toRef/toSelector) or points (fromX, fromY to toX, toY, in steps): sliders, canvases, maps.',
    inputSchema: object(
      {
        name: NAME,
        fromRef: REF,
        fromSelector: SELECTOR,
        fromX: COORDINATE,
        fromY: COORDINATE,
        toRef: REF,
        toSelector: SELECTOR,
        toX: COORDINATE,
        toY: COORDINATE,
        steps: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Points only; 10 by default.',
        },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_mouse',
    description:
      'Low-level mouse: action move (x, y), down or up (button), or wheel (deltaX, deltaY up to ±20000 pixels). Give x, y to move there first.',
    inputSchema: object(
      {
        name: NAME,
        action: { type: 'string', enum: ['move', 'down', 'up', 'wheel'] },
        x: COORDINATE,
        y: COORDINATE,
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        deltaX: { type: 'number', minimum: -20000, maximum: 20000 },
        deltaY: { type: 'number', minimum: -20000, maximum: 20000 },
      },
      ['name', 'action'],
    ),
  },
  {
    name: 'browser_press',
    description:
      'Press up to 32 keys in order, e.g. ["Enter"], ["Control+Shift+K"]. Modifiers: Alt, Control, ControlOrMeta, Meta, Shift, plus one key. ref/selector focuses an element first. Never a secret.',
    inputSchema: object(
      {
        name: NAME,
        keys: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 32 },
        ref: REF,
        selector: SELECTOR,
      },
      ['name', 'keys'],
    ),
  },
  {
    name: 'browser_scroll',
    description:
      'Scroll: an element into view (ref or selector), to the first place a text shows, by deltaX/deltaY pixels, or by pages (1 is a screen down, -1 up; up to ±20).',
    inputSchema: object(
      {
        name: NAME,
        ref: REF,
        selector: SELECTOR,
        text: { type: 'string' },
        deltaX: { type: 'number', minimum: -20000, maximum: 20000 },
        deltaY: { type: 'number', minimum: -20000, maximum: 20000 },
        pages: { type: 'number', minimum: -20, maximum: 20 },
      },
      ['name'],
    ),
  },
  {
    name: 'browser_select',
    description: 'Choose options of a select (ref or selector), by value or label. Up to 64.',
    inputSchema: object(
      { name: NAME, ref: REF, selector: SELECTOR, values: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      ['name', 'values'],
    ),
  },
  {
    name: 'browser_check',
    description: 'Tick (checked true) or untick (false) a checkbox or radio button (ref or selector).',
    inputSchema: object({ name: NAME, ref: REF, selector: SELECTOR, checked: { type: 'boolean' } }, [
      'name',
      'checked',
    ]),
  },
  {
    name: 'browser_fill_form',
    description:
      'Fill up to 32 fields at once. Each: ref or selector, plus exactly one of text, checked, option (select), value (slider, date, colour). Never a secret: a password field is flagged.',
    inputSchema: object(
      {
        name: NAME,
        fields: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: object({
            ref: REF,
            selector: SELECTOR,
            text: { type: 'string' },
            checked: { type: 'boolean' },
            option: { type: 'string' },
            value: { type: 'string' },
          }),
        },
      },
      ['name', 'fields'],
    ),
  },
  {
    name: 'browser_highlight',
    description: 'Outline an element (ref or selector) for the person watching. clear: true removes it.',
    inputSchema: object({ name: NAME, ref: REF, selector: SELECTOR, clear: { type: 'boolean' } }, ['name']),
  },
  {
    name: 'browser_eval',
    description:
      'Run your own JavaScript function in a page, in an isolated world (its DOM, none of its scripts); returns the value as JSON. Refused unless the owner turned on Page scripts.',
    inputSchema: object(
      {
        name: NAME,
        function: {
          type: 'string',
          description: 'A function expression: "() => document.title", or "(element) => …" with ref/selector.',
        },
        ref: REF,
        selector: SELECTOR,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 10_000, description: '5000 by default.' },
      },
      ['name', 'function'],
    ),
  },
  {
    name: 'browser_close',
    description: 'Close a page.',
    inputSchema: object({ name: NAME }, ['name']),
  },
  {
    name: 'browser_ask_owner',
    description:
      'Hand a page to the owner to act in it (a captcha, a payment, a consent screen): their tab comes forward ("Your turn here"). Then wait and read it.',
    inputSchema: object({ name: NAME, message: ASK_MESSAGE }, ['name']),
  },
  {
    name: 'browser_request_input',
    description:
      'Ask the owner for a login form in ONE input; the daemon types each field: plain (an e-mail you see), secret (a password) or code (a 2FA, email or SMS code; typed for you, never shown to you). Then input_wait. Next page: a new input with chain.',
    inputSchema: object(
      {
        name: NAME,
        prompt: INPUT_PROMPT,
        fields: {
          type: 'array',
          minItems: 1,
          maxItems: INPUT_MAX_FIELDS,
          items: object(
            {
              id: { type: 'string' },
              label: { type: 'string' },
              sensitivity: SENSITIVITY,
              ref: { type: 'string' },
              selector: { type: 'string' },
            },
            ['id', 'sensitivity'],
          ),
        },
        submit: INPUT_OPTIONS.submit,
        chain: INPUT_OPTIONS.chain,
        push: PUSH,
      },
      ['name'],
    ),
  },
  {
    name: 'secure_copy',
    description:
      "Seal a command's stdout or a page element (a token) as sealed:<name>; you see its length, never the value. Seal before reading it.",
    inputSchema: object(
      {
        name: { type: 'string' },
        source: {
          type: 'object',
          description: '{"kind":"command","argv":["gh","auth","token"]} or {"kind":"browser","key":"app","ref":"e3"}',
        },
      },
      ['name', 'source'],
    ),
  },
  { name: 'secure_list', description: 'List copies.', inputSchema: object({}) },
  {
    name: 'secure_discard',
    description: 'Drop a copy.',
    inputSchema: object({ handle: { type: 'string' } }, ['handle']),
  },
  {
    name: 'secure_paste',
    description:
      "Paste sealed:<name> into your terminal or a page field, save it as a secret, or save it onto an account, once allowed; then input_wait (an account save is the owner's tap: ask again to learn where it stands).",
    inputSchema: object(
      {
        handle: { type: 'string' },
        to: {
          type: 'object',
          description:
            '{"kind":"terminal","name":"dev"}, {"kind":"browser","name":"app","ref":"e3"} or {"kind":"secret","name":"VERCEL_TOKEN","scope":"project"} (scope: machine, project or ferret, default your project else the machine; name may be left out for a page copy of a known site), or {"kind":"account","account":"STRIPE","field":"API key"} (a field on an account your project uses) or {"kind":"account","name":"Stripe"} (a NEW API key account for the copy\'s site)',
        },
        prompt: { type: 'string' },
      },
      ['handle', 'to', 'prompt'],
    ),
  },
];

const CONFIG_PATH = {
  type: 'string',
  description:
    'A config file: machine.yaml, warden.yaml, learning.yaml, voice.yaml, account-defaults.yaml, logins/<id>.yaml, profiles/<name>.yaml, runtimes/<name>.yaml or components/<kind>/<name>.yaml.',
};
const CONFIG_TEXT = {
  type: 'string',
  description: 'The whole file, as YAML. Never a secret value: write ${secret:NAME} and ask the owner to store it.',
};

/**
 * The `config.*` tools (docs/config-files.md): this machine's configuration files, read, checked and
 * written. Refused unless the owner turned on "What agents may control › Ferretry settings"; even then a
 * write that loosens what the machine allows waits for the owner's confirmation.
 */
const CONFIG_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'config_read',
    description:
      'Read this machine’s Ferretry configuration: no path: every file and problem; a path: that file’s text and etag (pass it to config_write).',
    inputSchema: object({ path: CONFIG_PATH }),
  },
  {
    name: 'config_validate',
    description:
      'Check a config file’s text as if it were written, without writing it. Answers each problem with its line and the fix.',
    inputSchema: object({ path: CONFIG_PATH, text: CONFIG_TEXT }, ['path', 'text']),
  },
  {
    name: 'config_write',
    description:
      'Write a config file. Refused unless it checks. A change that loosens spending or what agents may do waits for the owner to confirm; tell them.',
    inputSchema: object(
      {
        path: CONFIG_PATH,
        text: CONFIG_TEXT,
        etag: { type: 'string', description: 'The etag config_read gave you, so a newer edit is never overwritten.' },
      },
      ['path', 'text'],
    ),
  },
];

/** `plugin_ask`, `config_ask` and `pair_ask` (docs/config-files.md "A ferret asks for a plugin or a setting", docs/pairing.md "A ferret asks for a pairing"): they change nothing; a person says yes or no on the request. */
const ASK_THE_OWNER_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'plugin_ask',
    description:
      'Ask the owner to turn plugins on or off. Nothing changes until they say yes; you are told their answer, so go on meanwhile. One open ask at a time; after a no, do not ask again.',
    inputSchema: object(
      {
        ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
          description: 'The plugins by id, as fy plugin list shows them. Several wishes of yours are ONE ask.',
        },
        to: { type: 'string', enum: ['on', 'off'] },
        why: {
          type: 'string',
          description: 'Why you need it, in plain words the owner reads: at most 280 characters, no links.',
        },
      },
      ['ids', 'to', 'why'],
    ),
  },
  {
    name: 'project_link',
    description:
      'Ask the owner to link a project to an AI login (runtime) and/or Git accounts, in ONE request with one yes. Nothing changes until they say yes; you are told their answer, so go on meanwhile. Only a lead asks; one open ask at a time; after a no, do not ask again.',
    inputSchema: object(
      {
        project: { type: 'string', description: 'The project by +handle, name or id, as the project list shows it.' },
        runtime: { type: 'string', description: 'The runtime its ferrets start on when a start names nothing.' },
        git: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 32,
          description: 'The Git accounts it uses, by name; the first is the default.',
        },
        why: {
          type: 'string',
          description: 'Why you need it, in plain words the owner reads: at most 280 characters, no links.',
        },
      },
      ['project', 'why'],
    ),
  },
  {
    name: 'config_ask',
    description:
      'Ask the owner to change settings of this machine. Nothing changes until they say yes; you are told their answer, so go on meanwhile. One open ask at a time; after a no, do not ask again.',
    inputSchema: object(
      {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Every setting of one job together: the owner says yes once, to all of it.',
          items: object(
            {
              path: { type: 'string', description: 'The settings file, as "limits.yaml" or "profiles/work.yaml".' },
              key: {
                type: 'array',
                items: { type: 'string' },
                minItems: 1,
                maxItems: 8,
                description: 'The setting in it, outermost name first: ["fleet", "memoryMax"].',
              },
              value: {
                description:
                  'What it should be; leave it out to take the setting away. A key or password is only ever named: "${secret:NAME}".',
              },
            },
            ['path', 'key'],
          ),
        },
        why: {
          type: 'string',
          description: 'Why you need it, in plain words the owner reads: at most 280 characters, no links.',
        },
      },
      ['changes', 'why'],
    ),
  },
  {
    name: 'pair_ask',
    description:
      'Ask the owner to add a new device (a phone, a laptop) to this machine. Ask them first if they did not say limited or full. You never see a code: the owner makes it on their own screen, and you are told only that one was made, or that they said no. One open ask at a time; after a no, do not ask again today.',
    inputSchema: object(
      {
        name: {
          type: 'string',
          maxLength: 40,
          description: 'What to call the new device, as the owner said it: "anna\'s phone".',
        },
        rights: {
          type: 'string',
          enum: ['limited', 'full'],
          description:
            'limited: the device may use ferrets and look; full: everything this machine allows. The owner picks again on the request.',
        },
        why: {
          type: 'string',
          maxLength: 200,
          description: 'One sentence for the owner: why this device is to be added.',
        },
      },
      ['name', 'rights', 'why'],
    ),
  },
];

/**
 * The `lessons.suggest` tool (docs/learning.md): how a ferret files a lesson for the owner to
 * review. The daemon derives the session from the credential alone and attaches the evidence — the
 * owner's own words — itself, so nothing here can name a session or carry a quote.
 */
const LESSON_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'lessons_suggest',
    description:
      'File a lesson for the owner to review: a correction they made, or a lasting preference. scope "repo": this project only; "global": every ferret. A duplicate merges.',
    inputSchema: object(
      {
        rule: {
          type: 'string',
          maxLength: LESSON_RULE_MAX_CHARS,
          description: 'One short imperative rule, e.g. "Run bun install inside the target package."',
        },
        scope: { type: 'string', enum: ['global', 'repo'] },
      },
      ['rule', 'scope'],
    ),
  },
];

/**
 * The `search_work` tool: tasks and agenda items by what they say, so a ferret finds the work that already
 * covers its idea before filing a second one. Read-only; the daemon decides what the caller may see.
 */
const SEARCH_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'search_work',
    description:
      'Find tasks and agenda items by words or id (F303) before filing a duplicate; state open|closed|all (open: true is state open); all adds old closed.',
    inputSchema: object(
      {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        kind: { type: 'string', enum: ['task', 'topic', 'agenda'] },
        open: { type: 'boolean' },
        state: { type: 'string', enum: ['open', 'closed', 'all'] },
        all: { type: 'boolean' },
      },
      ['query'],
    ),
  },
];

/**
 * The `ferret_settings` tool: a ferret changes its own model or thinking effort (or a helper's). Ferrets serves it
 * and applies it through the same runtime control as `fy ferret model|effort`; a change asked mid-turn is queued and
 * applies when the pane is back at its prompt (normally right after this turn), which the tool's answer says. Limits are the zod input's (`FerretSettingsToolInputSchema`).
 */
const FERRET_SETTINGS_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'ferret_settings',
    description:
      'Change your own model or thinking effort. Name at least one. Asked mid-turn (the usual case) it is queued and applies when your terminal is ready for your next message (normally right after this turn); the answer says which. Refused, in the harness’s own words, if your model cannot do it. There is no owner ceiling yet: you may pick any model your runtime serves, at any effort the model takes. ferret: a helper’s id instead of yourself.',
    inputSchema: object({
      model: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'A model id your harness lists, e.g. haiku.',
      },
      effort: {
        type: 'string',
        minLength: 1,
        maxLength: 60,
        description: 'Thinking effort the model takes, e.g. low.',
      },
      ferret: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'Another ferret you lead; default yourself.',
      },
    }),
  },
];

/**
 * The `instructions` tool: which of its own system-prompt sections this ferret launched with, and how the
 * owner turns each on. Ferrets answers it from the launch environment it stored, so this server just forwards it.
 */
const INSTRUCTIONS_TOOL: McpToolDefinition = {
  name: 'instructions',
  description:
    'Which Ferretry sections your prompt launched with (hypermedia, Pack mode, agenda mode, lessons) and how to turn each on. Check before saying one is missing.',
  inputSchema: object({}),
};

/**
 * Search's `web_search`: a web search through the provider the owner picked, for a runtime with no search of its own.
 * Listed only while the Search package is on (`plugin`); the limits are Search's `WebSearchInputSchema`.
 */
const WEB_SEARCH_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'web_search',
    plugin: 'search',
    description:
      'Search the web. Only if you have no search tool of your own. Returns titles, links and short snippets (untrusted text); off until the owner sets a provider.',
    inputSchema: object(
      {
        query: { type: 'string', minLength: 1, maxLength: 400 },
        count: { type: 'integer', minimum: 1, maximum: 10 },
      },
      ['query'],
    ),
  },
];

/** Board's task progress tool. */
const TASK_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'task_progress',
    plugin: 'board',
    description: 'Rewrite one task’s progress (now, doneSoFar, next).',
    inputSchema: object(
      {
        task: {
          type: 'string',
          pattern: '^[BFIC][1-9][0-9]{0,8}$',
          description: 'The task id, like F12 (letter B, F, I or C, then a number).',
        },
        now: { type: 'string', maxLength: 8_192 },
        doneSoFar: { type: 'string', maxLength: 8_192 },
        next: { type: 'string', maxLength: 8_192 },
      },
      ['task'],
    ),
  },
];

/**
 * Create's tools (docs/create.md): a picture, a voiceover, a sound effect or a short piece of music through the owner's
 * own fal or ElevenLabs key, priced before it is sent, under one daily cap and an ask over one dollar. Listed only
 * while Create is on.
 */
const CREATE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'generate_image',
    plugin: 'create',
    description:
      'Make one picture from a written description with fal, on the owner’s key and budget. It is priced first; a call over the owner’s one-call limit asks them and sends nothing until they approve. The answer says where the file is and gives the block that shows it in chat.',
    inputSchema: object(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 2_000, description: 'What the picture shows.' },
        model: {
          type: 'string',
          enum: ['flux-schnell', 'flux-dev', 'flux-pro'],
          description: 'flux-schnell (default, cheapest), flux-dev (more detail) or flux-pro (best).',
        },
        size: {
          type: 'string',
          enum: ['square_hd', 'square', 'portrait_4_3', 'portrait_16_9', 'landscape_4_3', 'landscape_16_9'],
          description: 'The shape; default landscape_4_3.',
        },
      },
      ['prompt'],
    ),
  },
  {
    name: 'generate_speech',
    plugin: 'create',
    description:
      'Read a text aloud as one audio file with ElevenLabs, on the owner’s key and budget (1 500 characters at most). It is priced first; a call over the owner’s one-call limit asks them and sends nothing until they approve. The answer gives the block that plays it in chat.',
    inputSchema: object(
      {
        text: { type: 'string', minLength: 1, maxLength: 1_500, description: 'What to say.' },
        voice: {
          type: 'string',
          description: 'An ElevenLabs voice id (letters and digits). Default: the premade voice Rachel.',
        },
        model: {
          type: 'string',
          enum: ['flash', 'multilingual'],
          description: 'flash (default, cheapest) or multilingual (richer, twice the price).',
        },
      },
      ['text'],
    ),
  },
  {
    name: 'generate_sfx',
    plugin: 'create',
    description:
      'Make one short sound effect from a description with fal, on the owner’s key and budget. It is priced first by its length; a call over the owner’s one-call limit asks them and sends nothing until they approve. The answer gives the block that plays it in chat.',
    inputSchema: object(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 500, description: 'The sound, in words.' },
        seconds: {
          type: 'number',
          minimum: 0.5,
          maximum: 22,
          description: 'How long it is; default 5. Billed by the second.',
        },
      },
      ['prompt'],
    ),
  },
  {
    name: 'generate_music',
    plugin: 'create',
    description:
      'Make a short piece of music from a description with fal, on the owner’s key and budget. fal bills it by the whole minute, so a 10 s jingle costs what a 60 s one does. It is priced first; a call over the owner’s one-call limit asks them and sends nothing until they approve. The answer gives the block that plays it in chat.',
    inputSchema: object(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 2_000, description: 'The music, in words.' },
        seconds: { type: 'integer', minimum: 3, maximum: 60, description: 'How long it is; default 30.' },
        instrumental: { type: 'boolean', description: 'True for no singing; default false.' },
      },
      ['prompt'],
    ),
  },
  {
    name: 'generate_video',
    plugin: 'create',
    description:
      'Queue one short video clip with fal (Kling 2.6 Pro, or Veo 3.1 Fast), on the owner’s key and budget. It is priced first and paid for when queued; a call over the owner’s one-call limit asks them and sends nothing until they approve. It answers a job id at once: the clip takes a few minutes, so fetch it with generation_status. Do not call it again for the same clip: that is charged again.',
    inputSchema: object(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 2_000, description: 'What the clip shows.' },
        model: {
          type: 'string',
          enum: ['kling', 'veo-fast'],
          description: 'kling (default; 5 or 10 s) or veo-fast (4, 6 or 8 s; 720p or 1080p).',
        },
        seconds: { type: 'integer', description: 'Length: kling 5 or 10 (default 5); veo-fast 4, 6 or 8 (default 8).' },
        aspect: {
          type: 'string',
          enum: ['16:9', '9:16', '1:1'],
          description: 'Shape; default 16:9 (veo-fast has no 1:1).',
        },
        resolution: { type: 'string', enum: ['720p', '1080p'], description: 'veo-fast only; default 720p.' },
        audio: { type: 'boolean', description: 'True for generated sound: it doubles the price. Default false.' },
      },
      ['prompt'],
    ),
  },
  {
    name: 'generation_status',
    plugin: 'create',
    description:
      'Check a video job that generate_video queued. While it is being made it says so; when it is ready it saves the clip and answers the lines that show it in chat. Checking is free and can be repeated; a job fal fails with no output is refunded.',
    inputSchema: object(
      { job: { type: 'string', pattern: '^vid_[0-9a-f]{12}$', description: 'The job id generate_video answered.' } },
      ['job'],
    ),
  },
  {
    name: 'generate_avatar_video',
    plugin: 'create',
    description:
      'Queue one talking-avatar video with HeyGen, on the owner’s key and budget: the avatar reads your script in the owner’s own avatar and voice. It is priced first and paid for when queued; a call over the owner’s one-call limit asks them and sends nothing until they approve. It answers a job id at once: the video takes a few minutes, so fetch it with avatar_video_status. Do not call it again for the same video: that is charged again.',
    inputSchema: object(
      {
        script: { type: 'string', minLength: 1, maxLength: 1_500, description: 'What the avatar says.' },
        avatar: { type: 'string', description: 'A HeyGen avatar id from the owner’s HeyGen account.' },
        voice: { type: 'string', description: 'A HeyGen voice id from the owner’s HeyGen account.' },
        aspect: { type: 'string', enum: ['16:9', '9:16'], description: 'Shape; default 16:9.' },
      },
      ['script', 'avatar', 'voice'],
    ),
  },
  {
    name: 'avatar_video_status',
    plugin: 'create',
    description:
      'Check an avatar video that generate_avatar_video queued. While it is being made it says so; when it is ready it saves the video and answers the lines that show it in chat. Checking is free and can be repeated.',
    inputSchema: object(
      {
        job: {
          type: 'string',
          pattern: '^avt_[0-9a-f]{12}$',
          description: 'The job id generate_avatar_video answered.',
        },
      },
      ['job'],
    ),
  },
];

/** Every tool this server lists, in the order a model reads them. */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  ...ADDED_BRIDGE_TOOLS,
  ...TERMINAL_AND_BROWSER_TOOLS,
  ...CONFIG_TOOLS,
  ...ASK_THE_OWNER_TOOLS,
  ...LESSON_TOOLS,
  ...FERRET_SETTINGS_TOOLS,
  ...SEARCH_TOOLS,
  ...WEB_SEARCH_TOOLS,
  ...TASK_TOOLS,
  ...CREATE_TOOLS,
  INSTRUCTIONS_TOOL,
];
