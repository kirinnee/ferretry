import { z } from 'zod';
import { isSecurityPath, PLUGIN_ID_PATTERN } from '../../contract/index.ts';
import { readDaemonHooks, type AddedDaemonHooks } from './daemon-hooks.ts';
import { readPluginLimits, type PluginLimits } from './os-limits.ts';

/**
 * AN ADDED PLUGIN'S MANIFEST, checked (docs/code-plugins.md, "The manifest"). `manifest.ts` is the in-tree `definePlugin`
 * shape; the daemon READS it as data (`lib/manifest-source.ts`: tokens in, plain JSON out, nothing evaluated anywhere) and checks the
 * result HERE before anything is shown to the owner or listed. Pure: the folder and the clock are somebody else's.
 *
 * What is refused is what an added plugin could use to pretend to be something it is not: an id an in-tree plugin holds,
 * a core or security-path claim, a route outside its own `/v1/<id>/`, and every field that wires it into the kernel's
 * in-process graph (`needs`, `uses`, `provides`, `hooks`) — a plugin that runs in its own process has no such wiring.
 */

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** Kinds that decide who may reach the machine or sign in as whom: core and security-path only. */
const SECURITY_KINDS: ReadonlySet<string> = new Set(['carrier', 'session-mode', 'credential-provider', 'login']);
/** Fields that wire a plugin into the daemon's own process; an added plugin has none of them. */
const IN_PROCESS_FIELDS = ['needs', 'uses', 'provides', 'hooks'] as const;

const TextSchema = (max: number) => z.string().trim().min(1).max(max);

/** The route facts the proxy and the review need; the rest of a descriptor is kept for the review as written. */
const RouteSchema = z.looseObject({ method: z.string(), path: z.string() });

const ProgramsSchema = z.array(TextSchema(200)).max(50);

export interface AddedRoute {
  readonly key: string;
  readonly method: (typeof METHODS)[number];
  /** The route's path pattern, `/v1/<id>/…` with `:name` captures and an optional trailing `*rest`. */
  readonly path: string;
}

export interface AddedManifest {
  readonly daemonHooks?: AddedDaemonHooks;
  readonly limits?: PluginLimits;
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly author: string;
  readonly describe: string;
  readonly whatChanged?: string;
  readonly osLimits: boolean;
  /** The plugin may load or run code at run time that was not in the build (`import(name)`, `eval`, a Worker): the owner is told in red, and the build keeps it. */
  readonly loadsCodeAtRunTime: boolean;
  readonly programs: readonly string[];
  readonly kinds: readonly string[];
  readonly routes: readonly AddedRoute[];
  /** One sentence per place the plugin hooks in, for the review and the listing. */
  readonly hookPoints: readonly string[];
}

export interface ManifestContext {
  /** The folder's name: the manifest must name the same id. */
  readonly folderId: string;
  /** Ids the build carries in-tree: an added plugin can never take one. */
  readonly inTreeIds: ReadonlySet<string>;
  /** First path segments under `/v1/` that Ferretry's own routes already start with (from the kernel's route table): never an added id. */
  readonly reservedSegments: ReadonlySet<string>;
  /** Whether an earlier version was approved: `whatChanged` is then required. */
  readonly hasApprovedVersion: boolean;
}

export type ManifestVerdict =
  | { readonly ok: true; readonly manifest: AddedManifest }
  | { readonly ok: false; readonly problems: readonly string[] };

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

function textField(
  raw: Readonly<Record<string, unknown>>,
  name: string,
  max: number,
  problems: string[],
): string | undefined {
  const parsed = TextSchema(max).safeParse(raw[name]);
  if (!parsed.success) {
    problems.push(`\`${name}\` must be text of 1 to ${String(max)} characters`);
    return undefined;
  }
  return parsed.data;
}

/** A route path inside `/v1/<id>/`: plain segments, `:name` captures and at most one trailing `*name`. */
function pathProblem(id: string, path: string): string | undefined {
  const prefix = `/v1/${id}`;
  if (path !== prefix && !path.startsWith(`${prefix}/`))
    return `route ${path} is outside /v1/${id}/ (an added plugin serves only its own prefix)`;
  const parts = path.split('/').slice(1);
  const bad = parts.findIndex(
    (part, index) =>
      part === '' ||
      part === '.' ||
      part === '..' ||
      /[\0\\]/u.test(part) ||
      (part.startsWith('*') && index !== parts.length - 1),
  );
  return bad === -1 ? undefined : `route ${path} has a segment that is empty, relative or misplaced`;
}

function routesOf(id: string, raw: unknown, problems: string[]): readonly AddedRoute[] {
  const out: AddedRoute[] = [];
  const keys = new Set<string>();
  for (const entry of list(raw)) {
    const route = RouteSchema.safeParse(entry);
    if (!route.success) {
      problems.push('a route must name its method and path');
      continue;
    }
    const { method, path } = route.data;
    // The key the owner reads is made HERE from the method and path the proxy will really match, never taken from the
    // route's own object, so the ask cannot name one route while another is served.
    const key = `${method} ${path}`;
    const detail = entry as Readonly<Record<string, unknown>>;
    if (!(METHODS as readonly string[]).includes(method)) {
      problems.push(`route ${key}: the method must be one of ${METHODS.join(', ')}`);
      continue;
    }
    const outside = pathProblem(id, path);
    if (outside !== undefined) {
      problems.push(outside);
      continue;
    }
    if (keys.has(key)) problems.push(`route ${key} is declared twice`);
    keys.add(key);
    // An added route is served behind the owner's sign-in and unlock like any other; it cannot waive either.
    if (
      detail.door !== undefined ||
      detail.unlockExempt === true ||
      detail.principal !== undefined ||
      detail.minimum === 'none'
    )
      problems.push(
        `route ${key}: an added plugin cannot serve a public route or skip sign-in or unlock, or be a worker route`,
      );
    out.push({ key, method: method as AddedRoute['method'], path });
  }
  return out;
}

function hookPointsOf(
  manifest: Readonly<Record<string, unknown>>,
  routes: readonly AddedRoute[],
  programs: readonly string[],
): string[] {
  const points = routes.map(route => `route ${route.key}`);
  const actions = record(manifest.actions);
  for (const verb of list(actions?.cli)) {
    const name = record(verb)?.verb;
    if (typeof name === 'string') points.push(`fy ${name}`);
  }
  for (const tool of list(actions?.agentTools)) {
    const name = record(tool)?.name;
    if (typeof name === 'string') points.push(`ferret tool ${name}`);
  }
  const ui = record(manifest.ui);
  for (const panel of list(ui?.panels)) {
    const slot = record(panel)?.slot;
    if (typeof slot === 'string') points.push(`panel in ${slot}`);
  }
  for (const screen of list(ui?.screens)) {
    const path = record(screen)?.path;
    if (typeof path === 'string') points.push(`screen ${path}`);
  }
  for (const tab of list(ui?.settings)) {
    const label = record(tab)?.label;
    if (typeof label === 'string') points.push(`settings tab ${label}`);
  }
  for (const rendererDecl of list(ui?.renderers)) {
    const key = record(rendererDecl)?.key;
    if (typeof key === 'string') points.push(`renderer ${key}`);
  }
  for (const layout of list(ui?.layouts)) {
    const id = record(layout)?.id;
    if (typeof id === 'string') points.push(`layout ${id}`);
  }
  for (const theme of list(ui?.themes)) {
    const id = record(theme)?.id;
    if (typeof id === 'string') points.push(`theme ${id}`);
  }
  for (const program of programs) points.push(`starts program ${program}`);
  return points;
}

/** Checks what `manifest.ts` was read as. Every problem is a sentence the owner or the author can act on. */
export function checkAddedManifest(raw: unknown, context: ManifestContext): ManifestVerdict {
  const manifest = record(raw);
  if (manifest === undefined)
    return { ok: false, problems: ['manifest.ts must export the plugin (export default definePlugin({ … }))'] };
  const problems: string[] = [];
  const id = manifest.id;
  if (typeof id !== 'string' || !PLUGIN_ID_PATTERN.test(id) || id.length > 40) {
    problems.push('`id` must be kebab-case, at most 40 characters');
  } else {
    if (id !== context.folderId)
      problems.push(`\`id\` is "${id}" but the folder is "${context.folderId}": they must match`);
    if (context.inTreeIds.has(id) || isSecurityPath(id))
      problems.push(`the id "${id}" belongs to a plugin built into Ferretry; an added plugin can never take it`);
    else if (context.reservedSegments.has(id))
      problems.push(
        `the id "${id}" starts routes Ferretry itself serves (/v1/${id}/…); an added plugin can never take it`,
      );
  }
  if (manifest.core === true) problems.push('an added plugin cannot be core');
  if (manifest.api !== 5) problems.push('`api` must be 5');
  const version = typeof manifest.version === 'string' && SEMVER.test(manifest.version) ? manifest.version : undefined;
  if (version === undefined) problems.push('`version` must be a semantic version such as 1.0.0');
  const title = textField(manifest, 'title', 200, problems);
  const author = textField(manifest, 'author', 200, problems);
  const describe = textField(manifest, 'describe', 500, problems);
  let whatChanged: string | undefined;
  if (manifest.whatChanged !== undefined || context.hasApprovedVersion) {
    whatChanged = textField(manifest, 'whatChanged', 2000, problems);
    if (whatChanged === undefined && context.hasApprovedVersion)
      problems.push('every version after the first needs `whatChanged`: the owner reads it above the diff');
  }
  const kinds = list(manifest.kinds).filter((kind): kind is string => typeof kind === 'string');
  for (const kind of kinds)
    if (SECURITY_KINDS.has(kind))
      problems.push(`kind "${kind}" is for core and security-path plugins; an added plugin cannot claim it`);
  for (const field of IN_PROCESS_FIELDS)
    if (manifest[field] !== undefined)
      problems.push(
        `\`${field}\` wires a plugin into the daemon's own process; an added plugin runs in its own and cannot declare it`,
      );
  const actions = record(manifest.actions);
  if (list(actions?.sockets).length > 0) problems.push('an added plugin cannot declare sockets yet');
  if (list(actions?.memberRoutes).length > 0) problems.push('an added plugin cannot declare member routes');
  const osLimits = manifest.osLimits === undefined ? false : manifest.osLimits;
  if (typeof osLimits !== 'boolean') problems.push('`osLimits` must be true or false');
  const loadsCodeAtRunTime = manifest.loadsCodeAtRunTime === undefined ? false : manifest.loadsCodeAtRunTime;
  if (typeof loadsCodeAtRunTime !== 'boolean') problems.push('`loadsCodeAtRunTime` must be true or false');
  const programs = manifest.programs === undefined ? [] : ProgramsSchema.safeParse(manifest.programs);
  if (!Array.isArray(programs) && !programs.success) problems.push('`programs` must be a list of program names');
  const programList = Array.isArray(programs) ? programs : programs.success ? programs.data : [];
  const routes = typeof id === 'string' ? routesOf(id, actions?.routes, problems) : [];
  let daemonHooks: AddedDaemonHooks | undefined;
  let limits: PluginLimits | undefined;
  try {
    daemonHooks = readDaemonHooks(typeof id === 'string' ? id : context.folderId, manifest);
    limits = readPluginLimits(manifest);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    manifest: {
      id: id as string,
      title: title as string,
      version: version as string,
      author: author as string,
      describe: describe as string,
      ...(whatChanged === undefined ? {} : { whatChanged }),
      osLimits: osLimits === true,
      loadsCodeAtRunTime: loadsCodeAtRunTime === true,
      programs: programList,
      kinds,
      routes,
      daemonHooks,
      limits,
      hookPoints: [
        ...hookPointsOf(manifest, routes, programList),
        ...(daemonHooks?.jobs ?? []).map(job => `job ${job.id} every ${String(job.everyMs)} ms`),
        ...(limits === undefined
          ? []
          : [
              `OS limits: ${String(limits.memoryMiB)} MiB; extra folders: ${String(limits.folders.length)} (manifest.ts)`,
            ]),
      ],
    },
  };
}
