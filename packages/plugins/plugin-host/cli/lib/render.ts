import {
  type AddedPluginView,
  AddedPluginListSchema,
  AddedPluginViewSchema,
  NewPluginAnswerSchema,
  PluginLogsSchema,
  PluginReviewSchema,
} from '../../contract/index.ts';

export const parseList = (raw: unknown): readonly AddedPluginView[] => AddedPluginListSchema.parse(raw).plugins;
export const parseView = (raw: unknown): AddedPluginView => AddedPluginViewSchema.parse(raw);
export const parseReview = (raw: unknown) => PluginReviewSchema.parse(raw);
export const parseLogs = (raw: unknown) => PluginLogsSchema.parse(raw);
export const parseCreated = (raw: unknown) => NewPluginAnswerSchema.parse(raw);

/** One line per plugin: its id, what it is doing and the one thing to know. */
export function listLines(plugins: readonly AddedPluginView[]): string[] {
  if (plugins.length === 0) return ['No plugins added. `fy plugin new <id>` writes a starter folder.'];
  const width = Math.max(...plugins.map(plugin => plugin.id.length));
  return plugins.map(plugin => {
    const version = plugin.approved?.version ?? plugin.pending?.version ?? '-';
    const note =
      plugin.pending !== undefined && plugin.approved !== undefined
        ? 'a newer version waits for your yes'
        : (plugin.reason ?? '');
    return `${plugin.id.padEnd(width)}  ${plugin.state.padEnd(16)}  ${version.padEnd(10)}  ${note}`.trimEnd();
  });
}

/** Everything about one plugin, as sentences. */
export function viewLines(plugin: AddedPluginView): string[] {
  const lines = [
    `${plugin.title ?? plugin.id} (${plugin.id}) — ${plugin.state}${plugin.reason === undefined ? '' : `: ${plugin.reason}`}`,
  ];
  if (plugin.describe !== undefined) lines.push(plugin.describe);
  if (plugin.author !== undefined) lines.push(`author     ${plugin.author}`);
  if (plugin.approved !== undefined)
    lines.push(`approved   ${plugin.approved.version} (${plugin.approved.hash.slice(0, 12)}) at ${plugin.approved.at}`);
  if (plugin.pending !== undefined) {
    lines.push(
      `waiting    ${plugin.pending.version ?? 'a version the daemon could not read'} (${plugin.pending.hash.slice(0, 12)})${plugin.pending.ask === undefined ? '' : ` — answer ^${plugin.pending.ask} in your agenda`}`,
    );
    if (plugin.pending.changedBy !== undefined) lines.push(`changed by ${plugin.pending.changedBy}`);
    if (plugin.pending.whatChanged !== undefined) lines.push(`what changed: ${plugin.pending.whatChanged}`);
    if (plugin.pending.refusal !== undefined) lines.push(`cannot be reviewed yet: ${plugin.pending.refusal}`);
  }
  if (plugin.error !== undefined) lines.push(`last error ${plugin.error}`);
  if (plugin.crashes > 0) lines.push(`crashes    ${String(plugin.crashes)} in the last 10 minutes`);
  if (plugin.shapes.length > 0) lines.push(`halves     ${plugin.shapes.join(' and ')}`);
  if (plugin.programs.length > 0) {
    lines.push(`starts     ${plugin.programs.join(', ')}`);
    lines.push('RED FLAG   this plugin can start programs on your machine with your rights');
  }
  if (plugin.loadsCodeAtRunTime)
    lines.push('RED FLAG   this plugin can load and run code at run time that you did not review');
  if (plugin.osLimits) lines.push('os limits  asked for; recorded, not enforced in this build');
  if (plugin.hookPoints.length > 0) lines.push('hooks in:', ...plugin.hookPoints.map(point => `  ${point}`));
  return lines;
}
