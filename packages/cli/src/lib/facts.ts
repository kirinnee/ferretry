/**
 * What the `fy` shell reads from a manifest on EVERY invocation, as plain data: its title and kinds, the verbs it routes,
 * the routes, sockets and tools the client's guard checks, the ports its plugin graph is drawn from, and the environment
 * names its `cli` half may read. Pure.
 *
 * Why it exists: a manifest is a module, and importing one evaluates every contract it names (zod schemas built at
 * import). Fifty-five of them were 677 modules and ~0.4 CPU-s that every `fy` call, even `fy --version`, paid before it
 * read its arguments. The generator (`scripts/gen/registries.ts`) runs {@link factsOf} over each manifest at build time and
 * writes the result into `src/generated/commands.ts`; the shell routes from that data and imports a manifest only for the
 * plugin whose verb runs. `tests/unit/facts.test.ts` proves the generated facts equal what {@link factsOf} reads from the
 * manifests this `fy` is built with, so the two cannot drift.
 */
import type { Manifest, RouteDecl, SettableDecl, SocketDecl, ToolDecl, VerbDecl } from '@ferretry/kernel/manifest';

/** A port token as the plugin graph reads it: its name only. */
interface PortName {
  readonly name: string;
}

export interface ManifestFacts {
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly core: boolean;
  /** In the fixed chat set simple mode keeps (`chatSet: true` in the manifest). */
  readonly chatSet?: true;
  /** Off until the owner's own line turns it on (`startsOff: true` in the manifest). */
  readonly startsOff?: true;
  readonly kinds: readonly Manifest['kinds'][number][];
  readonly words?: NonNullable<Manifest['words']>;
  /** The verb lines its `cli` half implements, with their help. */
  readonly cli: readonly VerbDecl[];
  readonly routes: readonly Pick<RouteDecl, 'key' | 'caller'>[];
  readonly sockets: readonly Pick<SocketDecl, 'key' | 'caller'>[];
  readonly agentTools: readonly Pick<ToolDecl, 'name' | 'caller'>[];
  readonly needs: Readonly<Record<string, PortName>>;
  readonly uses: Readonly<Record<string, PortName>>;
  readonly provides: Readonly<Record<string, PortName>>;
  /** The settings a person can ask a ferret for (`ui.settables`), for `fy setting`; absent when it declares none. */
  readonly settables?: readonly SettableDecl[];
  /** `permissions.cliEnvReads`: the environment names its `cli` half may read. */
  readonly cliEnvReads?: readonly string[];
}

const portNames = (tokens: Manifest['needs']): Readonly<Record<string, PortName>> =>
  Object.fromEntries(Object.entries(tokens ?? {}).map(([key, token]) => [key, { name: token.name }]));

/** The facts the shell reads from `manifest`. JSON-safe: the generator prints them as a literal. */
export function factsOf(manifest: Manifest): ManifestFacts {
  const actions = manifest.actions;
  return {
    id: manifest.id,
    title: manifest.title,
    version: manifest.version,
    core: manifest.core,
    ...(manifest.chatSet === true ? { chatSet: true as const } : {}),
    ...(manifest.startsOff === true ? { startsOff: true as const } : {}),
    kinds: [...manifest.kinds],
    ...(manifest.words === undefined ? {} : { words: manifest.words }),
    cli: actions?.cli ?? [],
    routes: (actions?.routes ?? []).map(route => ({ key: route.key, caller: route.caller })),
    sockets: (actions?.sockets ?? []).map(socket => ({ key: socket.key, caller: socket.caller })),
    agentTools: (actions?.agentTools ?? []).map(tool => ({ name: tool.name, caller: tool.caller })),
    needs: portNames(manifest.needs),
    uses: portNames(manifest.uses),
    provides: portNames(manifest.provides),
    ...((manifest.ui?.settables ?? []).length === 0 ? {} : { settables: manifest.ui?.settables ?? [] }),
    ...(manifest.permissions?.cliEnvReads === undefined ? {} : { cliEnvReads: manifest.permissions.cliEnvReads }),
  };
}
