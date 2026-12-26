/**
 * `fy board history`: what happened to tasks across a project (or one topic), newest first, one plain line each:
 * `<time> <&F12> <title>: <what happened>`. A page ends with the line that names the page after it. The words of an event
 * are the daemon's (`text`: `describeTaskEvent`, the one spelling every surface uses); a lane and a ferret read as the ids the event
 * holds, because a listing across projects has no one lane set to name them from.
 */
import { requireTopicId } from '@ferretry/core-asks/contract/v2';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type ProjectHistoryPage,
  ProjectHistoryPageSchema,
  type ProjectHistoryQueryInput,
  formatTaskRef,
} from '../../contract/index.ts';
import type { BoardOutput } from './ports.ts';

/** What the verb needs from the daemon: one page of the history. */
export interface ProjectHistoryGateway {
  history(query: ProjectHistoryQueryInput): Promise<ProjectHistoryPage>;
}

export class ClientProjectHistoryGateway implements ProjectHistoryGateway {
  constructor(private readonly client: Pick<PluginClient, 'call'>) {}

  async history(query: ProjectHistoryQueryInput) {
    const fields = Object.fromEntries(
      Object.entries(query)
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => [name, String(value)]),
    );
    return ProjectHistoryPageSchema.parse(await this.client.call<unknown>('GET /v1/board/history', { query: fields }));
  }
}

/** The words of a flag as the query spells them: a flag not given is not in it. */
export interface ProjectHistoryFlags {
  readonly project: string | undefined;
  readonly topic: string | undefined;
  readonly before: string | undefined;
  readonly limit: string | undefined;
  readonly json: boolean;
}

export class ProjectHistoryCommand {
  constructor(
    private readonly gateway: ProjectHistoryGateway,
    private readonly output: BoardOutput,
    private readonly binary: string,
  ) {}

  async run(flags: ProjectHistoryFlags): Promise<void> {
    const page = await this.gateway.history({
      ...(flags.project === undefined ? {} : { project: flags.project as never }),
      ...(flags.topic === undefined ? {} : { topic: requireTopicId(flags.topic) }),
      ...(flags.before === undefined ? {} : { before: flags.before }),
      ...(flags.limit === undefined ? {} : { limit: flags.limit }),
    });
    if (flags.json) return this.output.success(JSON.stringify(page, null, 2));
    for (const entry of page.entries) {
      this.output.success(`${entry.at} ${formatTaskRef({ id: entry.task })} ${entry.title}: ${entry.text}`);
    }
    if (page.entries.length === 0) this.output.success('no history yet');
    if (page.next !== null) this.output.success(`more: ${this.binary} board history --before ${page.next}`);
  }
}
