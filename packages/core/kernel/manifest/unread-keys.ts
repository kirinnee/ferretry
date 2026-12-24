import type { Manifest } from './types.ts';

/**
 * THE KEYS OF A MANIFEST THE HOST READS, and a check that a plugin names no other. A key the host does not read is a
 * declaration that does nothing and says nothing: the Mailbox wrote `state: [AttemptsFile]` beside `data` (not in it) for
 * four days, so its state port declared no file and every ledger call refused (`UndeclaredStateFileError`) with no error at
 * boot. Each list below is held to the manifest's own type by `satisfies Record<keyof …, true>`: a key added to the type
 * and not listed here, or listed here and not in the type, is a compile error, so this file and the type cannot drift.
 */
type Section<K extends keyof Manifest> = NonNullable<Manifest[K]>;

const TOP = {
  id: true,
  title: true,
  version: true,
  api: true,
  core: true,
  chatSet: true,
  simpleModeUi: true,
  kinds: true,
  words: true,
  author: true,
  describe: true,
  whatChanged: true,
  osLimits: true,
  limits: true,
  loadsCodeAtRunTime: true,
  programs: true,
  jobs: true,
  needs: true,
  uses: true,
  provides: true,
  actions: true,
  ui: true,
  data: true,
  hooks: true,
  order: true,
  priority: true,
  instructions: true,
  onboarding: true,
  doctor: true,
  preflight: true,
  selftest: true,
  workers: true,
  permissions: true,
  privacy: true,
  tail: true,
  agentReach: true,
  itemKinds: true,
  workSwitch: true,
  signer: true,
} as const satisfies Record<keyof Manifest, true>;
const DATA = {
  state: true,
  config: true,
  readModels: true,
  publishes: true,
  subscribes: true,
  items: true,
} as const satisfies Record<keyof Section<'data'>, true>;
const ACTIONS = {
  routes: true,
  sockets: true,
  memberRoutes: true,
  cli: true,
  agentTools: true,
  app: true,
} as const satisfies Record<keyof Section<'actions'>, true>;
const UI = {
  screens: true,
  panels: true,
  settings: true,
  renderers: true,
  layouts: true,
  themes: true,
  contextMenus: true,
  postProcessing: true,
  overlays: true,
  layout: true,
} as const satisfies Record<keyof Section<'ui'>, true>;
const HOOKS = { takes: true, offers: true } as const satisfies Record<keyof Section<'hooks'>, true>;
const ORDER = { after: true, before: true } as const satisfies Record<keyof Section<'order'>, true>;

const SECTIONS: readonly (readonly [string, Readonly<Record<string, true>>])[] = [
  ['data', DATA],
  ['actions', ACTIONS],
  ['ui', UI],
  ['hooks', HOOKS],
  ['order', ORDER],
];

/** Where a stray key most likely belonged, for the sentence. */
const BELONGS: Readonly<Record<string, string>> = {
  state: 'data.state',
  config: 'data.config',
  publishes: 'data.publishes',
  subscribes: 'data.subscribes',
  readModels: 'data.readModels',
  items: 'data.items',
  routes: 'actions.routes',
  sockets: 'actions.sockets',
  screens: 'ui.screens',
  panels: 'ui.panels',
  takes: 'hooks.takes',
  offers: 'hooks.offers',
};

/**
 * The type-level half: a literal with a top-level key the manifest has none of is a compile error at the declaration. A manifest
 * built with computed keys has a string index signature, which names no key to judge, so it is left to the walking test.
 */
export type StrayKeys<M> = string extends keyof M
  ? unknown
  : { readonly [K in Exclude<keyof M, keyof Manifest>]: never };

/** Every key of a manifest (and of its `data`, `actions`, `ui`, `hooks` and `order` sections) that the host reads nothing from. */
export function unreadKeyProblems(manifest: object): readonly string[] {
  const own = (value: object, known: Readonly<Record<string, true>>): string[] =>
    Object.keys(value).filter(key => !Object.hasOwn(known, key));
  const named = (manifest as { readonly id?: unknown }).id;
  const who = typeof named === 'string' ? named : 'a plugin';
  const found: string[] = [];
  for (const key of own(manifest, TOP)) {
    const belongs = BELONGS[key];
    found.push(
      `plugin ${who}: "${key}" is not a key the host reads from a manifest, so what it declares is never used${belongs === undefined ? '' : ` (did you mean ${belongs}?)`}`,
    );
  }
  for (const [section, known] of SECTIONS) {
    const value = (manifest as Readonly<Record<string, unknown>>)[section];
    if (typeof value !== 'object' || value === null) continue;
    for (const key of own(value, known))
      found.push(`plugin ${who}: "${section}.${key}" is not a key the host reads, so what it declares is never used`);
  }
  return found;
}
