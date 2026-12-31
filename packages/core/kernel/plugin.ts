import { z } from 'zod';
import {
  Carriers,
  ConfigChanged,
  DoctorChecks,
  defineConfig,
  neverLoosens,
  CONFIG_ASK_TOOL,
  ConfigAskInputSchema,
  PLUGIN_ASK_TOOL,
  PluginAskInputSchema,
  FerretAsksChanged,
  PluginsChanged,
  policyRef,
  RetentionConfigFile,
  SessionModes,
  spokenPlugin,
  MemoryBudgets,
  SyncObjects,
  WORK_PLUGINS,
} from './contract/index.ts';
import { MachineNameSchema } from './contract/kernel.ts';
import { appAction, definePlugin, route, settable, settingsTab, socket, tool } from './manifest/index.ts';
import { AgentConfigCallSchemas, AGENT_CONFIG_TOOLS } from './contract/agent-config.ts';

/**
 * `config/plugins.yaml` (§3.6): on or off per plugin. Core is always on whatever it says. `work` is the one switch for
 * the work surfaces (WORK_PLUGINS): absent means off.
 */
export const PluginsYamlSchema = z.strictObject({
  work: z.enum(['on', 'off']).optional(),
  /** Simple mode: `on` keeps only the core and the chat set (`chatSet` in the manifest); absent is off. */
  simple: z.enum(['on', 'off']).optional(),
  plugins: z.record(z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/), z.enum(['on', 'off'])).default({}),
});
export type PluginsYaml = z.infer<typeof PluginsYamlSchema>;

/** The plugins the `work` switch owns: defined with the core ids (`contract/ids.ts`), which `fy` reads. */
export { WORK_PLUGINS };

/**
 * Whether `config/plugins.yaml` leaves plugin `id` on. With `simple: on` exactly the chat set is on (`inChatSet`: the
 * manifest's `chatSet`), whatever any other line says. Otherwise a work plugin is on only if `work: on` AND its own line is not
 * `off`; a plugin that starts off (the manifest's `startsOff`) is on only if its own line says `on`; any other plugin is on
 * unless its own line says `off`. A missing or unreadable file is read as an empty one.
 */
export function pluginsYamlSaysOn(
  yaml: PluginsYaml | undefined,
  id: string,
  inChatSet = false,
  startsOff = false,
): boolean {
  if (yaml?.simple === 'on') return inChatSet;
  if (WORK_PLUGINS.includes(id) && yaml?.work !== 'on') return false;
  return (yaml?.plugins[id] ?? (startsOff ? 'off' : 'on')) === 'on';
}

/** What turning `work` on starts in this file: the work plugins whose own line is not `off`, as "Board, Agenda and Topics start". */
function workStarts(file: z.infer<typeof PluginsYamlSchema>): string {
  const names = WORK_PLUGINS.filter(id => file.plugins[id] !== 'off').map(
    id => `${id.slice(0, 1).toUpperCase()}${id.slice(1)}`,
  );
  if (names.length === 0) return 'nothing starts';
  const list =
    names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
  return `${list} start${names.length === 1 ? 's' : ''}`;
}

/**
 * Person-only and passkey-checked (§7.2): turning a plugin ON can widen what ferrets may do (a tool, an item), so it
 * is a loosening edit; turning one off only tightens. A plugin with no line is off when it starts off (`place.startsOff`), so
 * its first `on` line turns it on, and taking its `off` line away does not.
 */
export const PluginsConfig = defineConfig({
  file: 'plugins.yaml',
  schema: PluginsYamlSchema,
  axis: 'configure',
  personOnly: true,
  loosens: (before, after, place) =>
    (after.work === 'on' && before?.work !== 'on' ? [`turns work on (${workStarts(after)})`] : [])
      .concat(
        before?.simple === 'on' && after.simple !== 'on' ? ['turns simple mode off (every plugin starts again)'] : [],
      )
      .concat(
        Object.entries(after.plugins)
          .filter(
            ([id, state]) =>
              state === 'on' && (before?.plugins[id] ?? (place?.startsOff?.(id) === true ? 'off' : 'on')) === 'off',
          )
          .map(([id]) => `turns ${place?.titleOf?.(id) ?? spokenPlugin(id)} on`),
      )
      .concat(
        Object.keys(before?.plugins ?? {})
          .filter(
            id => before?.plugins[id] === 'off' && after.plugins[id] === undefined && place?.startsOff?.(id) !== true,
          )
          // How the file says it (its `off` line is gone) is no matter of the person who answers: the plugin starts.
          .map(id => `turns ${place?.titleOf?.(id) ?? spokenPlugin(id)} on`),
      ),
});

/**
 * `config/host.yaml` (docs/config-files.md): what the owner calls this machine. Absent, or no `name`, the host name is
 * the name. Not `machine.yaml`: a v4 home still carries one, which a strict v5 reader would refuse. It names, and
 * widens nothing, so no edit of it is ever held.
 */
export const HostConfigFile = defineConfig({
  file: 'host.yaml',
  schema: z.strictObject({ name: MachineNameSchema.optional() }),
  axis: 'configure',
  personOnly: true,
  loosens: neverLoosens,
});

/** Gate's vocabulary by name: the kernel carries these refs and never reads them (§7.1). */
const FLEET_USE = { capability: policyRef('capability', 'fleet'), axis: 'use' } as const;
const FLEET_CONFIGURED = policyRef('audit', 'fleet.configured');
const FLEET_CONFIGURE = { capability: policyRef('capability', 'fleet'), axis: 'configure' } as const;
const RETENTION_PURGED = policyRef('audit', 'retention.purged');

/**
 * The Kernel's own declaration (§2.2). Exported as `@ferretry/kernel/plugin` rather than `./manifest`, because
 * `@ferretry/kernel/manifest` is the SDK every other manifest imports. Its routes are served by `host/kernel-half.ts`.
 */
export default definePlugin({
  id: 'kernel',
  title: 'Kernel',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  words: [
    { word: 'home', means: 'the folder a daemon keeps everything in', insteadOf: ['state home', 'FY_HOME'] },
    { word: 'data', means: 'what a plugin keeps in its folder', insteadOf: ['store', 'db'] },
    { word: 'job', means: 'background work a plugin runs', insteadOf: ['timer'] },
    { word: 'loop', means: 'repeating work toward one outcome (the Loops plugin)' },
    { word: 'identity', means: "the daemon's own signing key", insteadOf: ['fingerprint'] },
  ],
  actions: {
    routes: [
      // §9.6: the session-layer version, read before anything else (the full-screen skew sentence needs it pre-auth).
      route('GET /v1/health', {
        minimum: 'none',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a version read records nothing' },
        guard: { none: 'the protocol number, the daemon version and the one feature name only' },
      }),
      // Today's liveness answer, kept (parity): `fy daemon status` and supervisors wait on it.
      route('GET /healthz', {
        minimum: 'none',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a liveness read records nothing' },
        guard: { none: 'status, uptime, pid and version only' },
      }),
      // §9.6 review r13 finding 3: Gate's descriptor for the inventory read.
      route('GET /v1/plugins', {
        minimum: 'authenticated',
        caller: 'any',
        unlockExempt: true,
        noStore: true,
        audit: { skip: 'the bootstrap read records nothing' },
        guard: { none: 'plugin ids, on/off and contract hashes only' },
      }),
      // The plugin switch (S7a): `fy plugin on|off`'s rules behind a screen. Admitted exactly as `PUT /v1/config/file` is for
      // `plugins.yaml` (same capability, same per-file verdict, same passkey step-up, same loosening hold, same record).
      route('POST /v1/plugins/switch', {
        naturallyIdempotent:
          'it writes plugins.yaml to say the plugin is on (or off); asking again finds it already so',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: {
          none: 'plugin ids and their on/off state, and what waits for the owner; never a file’s text or a value',
        },
      }),
      // What ferrets asked the owner for, and the person's answer to one. The answer is judged per file as a change in Settings is (the yes
      // to a plugin is the very switch above); a passkey is asked for every yes from a paired device.
      route('GET /v1/config/asks', {
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { skip: 'a read of what waits for the owner' },
        guard: 'secrets',
      }),
      route('POST /v1/config/asks/answer', {
        naturallyIdempotent: 'an ask is answered once: a repeat finds it gone and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'what became of the ask and whether a restart is needed' },
      }),
      // The seconds after a yes: Undo puts the earlier values back (a passkey only when going back allows more), Keep ends the time.
      route('POST /v1/config/asks/undo', {
        naturallyIdempotent: 'an Undo is made once: a repeat finds it gone and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'what became of the change and whether a restart is needed; never a file’s text' },
      }),
      // The way past a no (docs/bypass.md): a ferret asks the owner for the very call that was refused it.
      route('POST /v1/bypass', {
        naturallyIdempotent: 'one refused call is one Request: asking for it again finds the one that stands',
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: { skip: 'it asks and changes nothing: what an Allow runs is recorded by the route it runs' },
        guard: { none: 'one sentence of ours: that the owner is asked' },
        ferretOnly: 'a ferret asks past the no it was given, with `fy bypass`, which comes with the daemon',
      }),
      // Simple mode's confirm: the plugins turning it on would stop and the ones it keeps (the CLI prints the same list).
      route('GET /v1/plugins/simple', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a plan read records nothing' },
        guard: { none: 'plugin ids and titles only' },
      }),
      // Today's `GET /v1/doctor` (R-0081): the host diagnosis, now the rows every plugin's declared checks give.
      route('GET /v1/doctor', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a diagnosis read records nothing' },
        guard: { none: 'check names and sentences the checks wrote; never a secret' },
      }),
      // R-0246: the agent's tool door. It names no ferret and no plugin: the credential it carries decides who the
      // caller is, and each tool is admitted by its own declaration (`callTool`). Over a privileged local carrier only.
      route('POST /v1/agent/tools', {
        minimum: 'none',
        caller: 'any',
        privilegedOnly: true,
        noStore: true,
        audit: { skip: 'each tool records itself, by its own declaration' },
        guard: { none: 'the answer is the tool’s, already guarded by the tool’s own declaration' },
      }),
      // The configuration files (docs/config-files.md, D2 #3): today's three routes, served here because every plugin's
      // files are the kernel's to read and write. Gate answers per file which capability and axis the act needs.
      // What is in effect and what is wrong, for every declared file (today's `GET /v1/config/status`).
      route('GET /v1/config/status', {
        minimum: 'operator',
        caller: 'any',
        capability: FLEET_USE,
        noStore: true,
        audit: { skip: 'a read of what the configuration files stand at' },
        guard: { none: 'file names, kinds, states and located issues; never a file’s text or a value' },
      }),
      route('GET /v1/config/file', {
        minimum: 'operator',
        caller: 'any',
        capability: FLEET_USE,
        noStore: true,
        audit: { skip: 'a read of one configuration file' },
        guard: {
          none: 'a configuration file names secrets as ${secret:NAME} (a raw secret is refused on write; a file written before that rule can still hold one under a flag name, shown masked on every read)',
        },
      }),
      route('PUT /v1/config/file', {
        naturallyIdempotent: 'it writes the file to the text given, so the same text again leaves the same file',
        minimum: 'operator',
        caller: 'person',
        ferretDoor: 'a ferret writes a config file with config_write, where the owner turned "Ferretry settings" on',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'the answer names the path, the etag and what waits for the owner; never the text or a value' },
      }),
      // Removing one declared file (kernel batch #11: the CLI's `rm` verbs over a config collection item). The same
      // descriptor as `PUT`: Gate admits it per file, and a removal that loosens is held for the owner.
      route('DELETE /v1/config/file', {
        naturallyIdempotent: 'removing a file that is already removed leaves it removed',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'the answer names the path, the etag and what waits for the owner; never the text or a value' },
      }),
      route('POST /v1/config/confirm', {
        naturallyIdempotent:
          'it confirms the held edit named by path and etag; a repeat finds nothing held at that etag and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'the answer names the path and whether the held edit was confirmed; never a value' },
      }),
      route('POST /v1/config/discard', {
        naturallyIdempotent:
          'it drops the held edit named by path and etag; a repeat finds nothing held at that etag and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'the answer names the path and whether the held edit was dropped; never a value' },
      }),
      route('POST /v1/config/confirm-set', {
        naturallyIdempotent:
          'it confirms each held edit of the list by path and etag; a repeat finds nothing held at those etags and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: {
          none: 'the answer names each path and what became of it; never a sentence of what changed or a value',
        },
      }),
      route('POST /v1/config/discard-set', {
        naturallyIdempotent:
          'it drops each held edit of the list by path and etag; a repeat finds nothing held at those etags and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_USE,
        noStore: true,
        audit: { record: FLEET_CONFIGURED },
        guard: {
          none: 'the answer names each path and what became of it; never a sentence of what changed or a value',
        },
      }),
      // The agent's config door (today's `POST /v1/agent/config`): authenticated by the session credential alone, over a
      // privileged local carrier, and refused unless the owner turned "Ferretry settings" on. It is an agent's ONLY write
      // door: `PUT /v1/config/file` is a person's. Each call is admitted by the declaration of the tool it names.
      route('POST /v1/agent/config', {
        minimum: 'none',
        caller: 'any',
        privilegedOnly: true,
        noStore: true,
        // The Dispatcher admits this route with no standing (`minimum: 'none'`), so ITS record would name nobody
        // (round-3 review N2b). The handler records instead, as the tool the body names, with the standing that tool
        // was admitted with: today's `fleet.configured`, `action: agent-config`, `by: agent` and the ferret.
        audit: { skip: "recorded by the handler as the tool it names, with that tool's admitted standing" },
        guard: { none: 'file names, etags, located issues and what waits for the owner; never a secret value' },
      }),
      // Retention (CORE-20): what `fy purge` would delete, and the delete. Both are `fleet.configure`: a remote device holds
      // it only behind the passkey unlock, and the host's admin token is ungoverned. The delete records ONE line per purge.
      route('GET /v1/retention/due', {
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_CONFIGURE,
        noStore: true,
        audit: { skip: 'a dry run: it lists what a purge would delete and changes nothing' },
        guard: { none: 'ferret, task and ask ids with due times; never a transcript, a config or a secret' },
      }),
      route('POST /v1/retention/purge', {
        naturallyIdempotent:
          'it deletes what is archived and due; a repeat finds those items already gone and deletes nothing more',
        minimum: 'operator',
        caller: 'person',
        capability: FLEET_CONFIGURE,
        noStore: true,
        audit: { record: RETENTION_PURGED },
        guard: { none: 'counts, ids and the plugin’s own refusal sentences; never a transcript, a config or a secret' },
      }),
      // §1.3.
      route('GET /v1/glossary', {
        minimum: 'authenticated',
        caller: 'any',
        audit: { skip: 'public vocabulary' },
        guard: { none: 'public vocabulary' },
      }),
    ],
    // Settings › Plugins asks the Updates plugin to restart the daemon, so a change a switch wrote takes effect: declared here so the
    // kernel app half consumes that route by the one rule every client half follows (`contract-consumes`).
    app: [appAction('plugins.restart', { on: 'daemon', label: 'Restart now', calls: 'POST /v1/daemon/restart' })],
    // The agent's config tools (docs/config-files.md), today's names, schemas and words: live for every ferret. Each is a
    // ferret's alone (the session credential names it), refused unless "Ferretry settings" is on, and a write that
    // loosens waits for the owner: the agent can never confirm its own held edit. Each is recorded as today's route was
    // (`fleet.configured`, `action: agent-config`), because today's tools all went through `POST /v1/agent/config`.
    agentTools: [
      tool('config_read', {
        minimum: 'authenticated',
        caller: 'any',
        privilegedOnly: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'file names, text with ${secret:NAME} references only, etags and located issues' },
        input: AgentConfigCallSchemas.config_read,
        summary: AGENT_CONFIG_TOOLS.config_read,
      }),
      tool('config_validate', {
        minimum: 'authenticated',
        caller: 'any',
        privilegedOnly: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'located issues; never the offending value' },
        input: AgentConfigCallSchemas.config_validate,
        summary: AGENT_CONFIG_TOOLS.config_validate,
      }),
      tool('config_write', {
        minimum: 'authenticated',
        caller: 'any',
        privilegedOnly: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'the path, the etag, located issues and what waits for the owner; never a value' },
        input: AgentConfigCallSchemas.config_write,
        summary: AGENT_CONFIG_TOOLS.config_write,
      }),
      // A ferret asks, a person decides (docs/config-files.md). Not behind "Ferretry settings": an ask changes nothing.
      tool(PLUGIN_ASK_TOOL.name, {
        minimum: 'authenticated',
        caller: 'any',
        privilegedOnly: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'plugin titles and what became of the ask' },
        input: PluginAskInputSchema,
        summary: PLUGIN_ASK_TOOL.summary,
      }),
      tool(CONFIG_ASK_TOOL.name, {
        minimum: 'authenticated',
        caller: 'any',
        privilegedOnly: true,
        audit: { record: FLEET_CONFIGURED },
        guard: { none: 'the names of settings files and what became of the ask, never a value of the file' },
        input: ConfigAskInputSchema,
        summary: CONFIG_ASK_TOOL.summary,
      }),
    ],
    sockets: [
      // The plugin event bus (`PluginClient.subscribe`): one { name, payload } frame per event the caller may see.
      socket('GET /v1/bus', {
        minimum: 'authenticated',
        caller: 'any',
        audit: { skip: 'a live feed of wake-ups records nothing' },
        guard: 'secrets',
      }),
      // Device Sync (CORE-44): the objects a device keeps a copy of, resumed by version. Each object is guarded by its source.
      // `fleet.use`: an object here is a fleet row or an agenda count, and a device narrowed off `fleet.use` is refused those
      // routes today, so it may not follow them. The unlock is asked as it is of every route.
      socket('GET /v1/sync', {
        minimum: 'authenticated',
        caller: 'any',
        capability: FLEET_USE,
        audit: { skip: 'a live feed of changes records nothing' },
        guard: 'secrets',
      }),
    ],
  },
  /** Never reached by a ferret, through any root: the daemon's signing key (`PrivacyDecl`). */
  privacy: {
    private: ['identity.json'],
  },
  // The settings every daemon has (today's Health and Advanced groups): the host checks, their reachability tab, and the
  // configuration files. After Access (20-23) and the plugins' own tabs, before the daemon-wide ones at 90 and above.
  ui: {
    settings: [
      settingsTab('name', { icon: 'tag', group: 'general', label: 'Name', order: 10 }),
      settingsTab('simple', { icon: 'messages', group: 'general', label: 'Simple mode', order: 11 }),
      settingsTab('plugins', { icon: 'plug-zap', group: 'general', label: 'Plugins', order: 20 }),
      settingsTab('doctor', { icon: 'stethoscope', group: 'health', label: 'Doctor', order: 80 }),
      settingsTab('host-checks', { icon: 'server', group: 'health', label: 'Host checks', order: 81 }),
      settingsTab('files', { icon: 'file-cog', group: 'advanced', label: 'Files', order: 90 }),
    ],
    // How the app looks on one device. The app's shell owns these stores, so the shell binds them
    // (`packages/app/src/shell/setting-bindings.ts`), and the Kernel, whose settings every daemon has, declares them.
    settables: [
      settable('look.mode', {
        where: 'device',
        title: 'Colour mode',
        says: ['dark', 'light', 'black', 'white', 'bright', 'night', 'theme', 'mode', 'colours', 'colors'],
        value: {
          kind: 'choice',
          options: [
            { id: 'system', label: 'Auto' },
            { id: 'light', label: 'Light' },
            { id: 'dark', label: 'Dark' },
          ],
        },
      }),
      settable('look.text-size', {
        where: 'device',
        title: 'Text size',
        says: ['text', 'font', 'letters', 'size', 'big', 'small', 'read'],
        value: {
          kind: 'choice',
          options: [
            { id: 'default', label: 'Default' },
            { id: 'large', label: 'Large' },
            { id: 'larger', label: 'Larger' },
          ],
          less: 'smaller',
          more: 'bigger',
        },
      }),
      settable('look.motion', {
        where: 'device',
        title: 'Motion',
        says: ['motion', 'animation', 'animations', 'moving', 'moves', 'still'],
        value: {
          kind: 'choice',
          options: [
            { id: 'system', label: 'Follow system' },
            { id: 'reduced', label: 'Reduced' },
          ],
        },
      }),
      // The menu and the room between rows, on this device and at the width it is held at (`layoutBindings`, the app's shell).
      settable('layout.menu', {
        where: 'device',
        title: 'Where the menu is',
        says: ['menu', 'navigation', 'nav', 'bar', 'bottom', 'side', 'sidebar', 'tabs', 'places', 'layout'],
        value: {
          kind: 'choice',
          options: [
            { id: 'side', label: 'In the side menu' },
            { id: 'bottom', label: 'A bar at the bottom' },
          ],
        },
        note: 'At this screen size. Your phone and laptop each keep their own.',
      }),
      settable('layout.density', {
        where: 'device',
        title: 'Row room',
        says: ['density', 'dense', 'compact', 'comfortable', 'spacing', 'room', 'tight', 'crowded', 'rows', 'layout'],
        value: {
          kind: 'choice',
          options: [
            { id: 'comfortable', label: 'Comfortable' },
            { id: 'compact', label: 'Compact' },
          ],
        },
        note: 'At this screen size. Your phone and laptop each keep their own.',
      }),
    ],
  },
  data: {
    publishes: [PluginsChanged, ConfigChanged, FerretAsksChanged],
    config: [PluginsConfig, HostConfigFile, RetentionConfigFile],
  },
  hooks: {
    offers: [
      { hook: Carriers },
      { hook: SessionModes },
      { hook: DoctorChecks },
      { hook: SyncObjects },
      { hook: MemoryBudgets },
    ],
  },
});
