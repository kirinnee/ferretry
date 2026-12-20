/**
 * THE OTHER DOMAINS' FILES, THE READS. Each is another plugin's own route called by key (Projects depends on none of
 * them); a read raises nothing and writes nothing. A failure is the daemon's own sentence, never an empty file.
 */
import type { ProjectsClient } from '../../../lib/client.ts';
import {
  ConfigFileViewSchema,
  type ConfigFileView,
  ToolsViewSchema,
  type ToolsView,
  WatchOverviewViewSchema,
  type WatchRow,
} from './domain-files-model.ts';

const CONFIG_READ = 'GET /v1/config/file' as const;
const WATCH_READ = 'GET /v1/pulls/watch' as const;
const TOOLS_READ = 'GET /v1/tools' as const;

/** Loops' file for the project, read through the kernel's config route. Absent is `exists: false`. */
export const readLoopsFile = async (client: ProjectsClient, projectId: string): Promise<ConfigFileView> =>
  ConfigFileViewSchema.parse(
    await client.call(CONFIG_READ, { query: { path: `loop-projects/${projectId}.yaml` }, quiet: true }),
  );

/** What Tools holds for the project, through Tools' own project-filtered read (never the file, never a slot's pointer). */
export const readToolsView = async (client: ProjectsClient, projectId: string): Promise<ToolsView> =>
  ToolsViewSchema.parse(await client.call(TOOLS_READ, { query: { project: projectId }, quiet: true }));

/** The project's row in Pulls' watch overview, or `undefined` when the watcher does not list it. */
export const readWatchRow = async (client: ProjectsClient, projectId: string): Promise<WatchRow | undefined> =>
  WatchOverviewViewSchema.parse(await client.call(WATCH_READ, { quiet: true })).projects.find(
    row => row.project === projectId,
  );
