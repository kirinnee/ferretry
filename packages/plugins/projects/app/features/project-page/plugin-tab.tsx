import { createElement } from 'react';
import type { ProjectsInsights } from '../../../contract/index.ts';

/**
 * A TAB ANOTHER PLUGIN DRAWS (Board, PRs, Runs): its panel, given this project's id and daemon. The panel mounts when the
 * tab is opened, so it reads what it needs then and not before, and keeps its own last reading when a refresh fails.
 */
export function PluginTab({
  provided,
  project,
  daemon,
}: {
  readonly provided: ProjectsInsights;
  readonly project: string;
  readonly daemon: string;
}) {
  return createElement(provided.panel as never, { project, daemon });
}
