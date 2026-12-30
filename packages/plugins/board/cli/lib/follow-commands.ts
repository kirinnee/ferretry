/** `fy notice follow` and `unfollow`: a ferret hears of a pull request, also of one that hangs on no task. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { FollowsResponseSchema, PULL_EVENTS, type PullEvent, prUrlParts } from '../../contract/index.ts';
import { refuse } from './errors.ts';
import type { BoardOutput } from './ports.ts';

const eventsOf = (given: string | undefined): PullEvent[] | undefined => {
  if (given === undefined) return undefined;
  const names = given.split(',').flatMap(each => (each.trim() === '' ? [] : [each.trim()]));
  const unknown = names.filter(each => !(PULL_EVENTS as readonly string[]).includes(each));
  if (names.length === 0 || unknown.length > 0)
    refuse(
      `--on takes ${PULL_EVENTS.join(', ')}, with a comma between them${unknown.length === 0 ? '' : ` (not ${unknown.join(', ')})`}`,
    );
  return names as PullEvent[];
};

const requireUrl = (url: string): string =>
  prUrlParts(url) === null
    ? refuse('name the pull request by its address: https://github.com/<owner>/<repo>/pull/<n>')
    : url;

export class FollowCommands {
  constructor(
    private readonly client: PluginClient,
    private readonly output: BoardOutput,
  ) {}

  /** With no address: what is followed now. */
  async follow(url: string, on: string | undefined, json: boolean): Promise<void> {
    if (url === '') return this.say(await this.client.call<unknown>('GET /v1/board/follows', {}), json);
    const events = eventsOf(on);
    const body = { url: requireUrl(url), ...(events === undefined ? {} : { on: events }) };
    this.say(await this.client.call<unknown>('POST /v1/board/follows', { body }), json);
  }

  async unfollow(url: string, json: boolean): Promise<void> {
    this.say(await this.client.call<unknown>('POST /v1/board/follows/end', { body: { url: requireUrl(url) } }), json);
  }

  private say(answer: unknown, json: boolean): void {
    const { follows } = FollowsResponseSchema.parse(answer);
    if (json) return this.output.success(JSON.stringify({ follows }));
    this.output.success(
      follows.length === 0
        ? 'You follow no pull request.'
        : ['You follow:', ...follows.map(({ url, on }) => `- ${url} (${on.join(', ')})`)].join('\n'),
    );
  }
}
