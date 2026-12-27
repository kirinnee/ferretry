import {
  AgendaCreateSchema,
  type AgendaCreate,
  askReference,
  requireTopicId,
  topicReference,
} from '@ferretry/core-asks/contract/v2';
import {
  type DecisionsResponse,
  SPLIT_NOT_NOW,
  SPLIT_YES,
  type TopicMoveRequest,
  type TopicMoveResponse,
  type TopicTreeResponse,
  AskIdTextSchema,
  formatTaskRef,
  splitAgendaTitle,
} from '../../contract/index.ts';
import { refuse } from './errors.ts';
import type { BoardOutput } from './ports.ts';
import { renderDecisions, renderMove, renderTopicTasks } from './topics-render.ts';
import { requireTaskRef } from './board-request.ts';

/** What the topic verbs need from the daemon: the board's three topic routes, and Asks' own to raise the suggestion. */
export interface TopicsGateway {
  tree(topic: string): Promise<TopicTreeResponse>;
  move(topic: string, request: TopicMoveRequest): Promise<TopicMoveResponse>;
  decisions(topic?: string): Promise<DecisionsResponse>;
  /** A topic's words, as Asks reads it. */
  topicWords(topic: string): Promise<{ readonly title: string; readonly premise: string }>;
  /** The titles of the OPEN agendas on the topic (the one suggestion a topic holds at a time is found by its title). */
  openAgendaTitles(topic: string): Promise<readonly string[]>;
  /** Raises the agenda as the calling ferret, once per `requestId`. */
  raiseAgenda(body: AgendaCreate, requestId: string): Promise<{ readonly id: string }>;
}

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

const requireAsk = (value: string, label: string): string => {
  const parsed = AskIdTextSchema.safeParse(value.trim().replace(/^\^/u, '').toUpperCase());
  return parsed.success ? parsed.data : refuse(`${label} must be an ask id like A12, got "${value}"`);
};

const requireTopic = (value: string, label: string): string => {
  try {
    return requireTopicId(value);
  } catch (error) {
    return refuse(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** The tasks a split names: `&F1 F2`, each once. */
const requireTasks = (words: readonly string[]): readonly string[] => {
  if (words.length === 0)
    refuse('name the top tasks to move: fy topic split <topic> <task>... --title "<new topic>" --why "<why>"');
  return [...new Set(words.map(word => requireTaskRef(word).id))];
};

export interface SplitOptions {
  readonly title: string | undefined;
  readonly why: string | undefined;
  readonly json: boolean;
}

export interface MoveOptions {
  readonly to: string | undefined;
  readonly agenda: string | undefined;
  readonly json: boolean;
}

/**
 * `fy topic tasks|split|move` and `fy board decisions`. A ferret that judges a topic too big SUGGESTS a split (one agenda on the topic, so
 * the owner decides); the tasks move only once the owner has said yes (`move`), or when the owner moves them.
 */
export class TopicsController {
  constructor(
    private readonly gateway: TopicsGateway,
    private readonly output: Pick<BoardOutput, 'success'>,
    private readonly binary: string,
  ) {}

  async tasks(topic: string, json: boolean): Promise<void> {
    const tree = await this.gateway.tree(requireTopic(topic, 'the topic'));
    this.output.success(json ? asJson(tree) : renderTopicTasks(tree));
  }

  async decisions(topic: string | undefined, json: boolean): Promise<void> {
    const answer = await this.gateway.decisions(topic === undefined ? undefined : requireTopic(topic, '--topic'));
    this.output.success(json ? asJson(answer) : renderDecisions(answer));
  }

  /** Raises ONE agenda on the topic: "Split <x> into <new title>?" with the tasks that would move, Split / Not now and a recommendation. */
  async split(topic: string, named: readonly string[], options: SplitOptions): Promise<void> {
    const id = requireTopic(topic, 'the topic');
    const tasks = requireTasks(named);
    const title = options.title?.trim();
    if (title === undefined || title === '') refuse('say what the new topic is called: --title "<new topic>"');
    const why = options.why?.trim();
    if (why === undefined || why === '')
      refuse('say why it should split: --why "<one or two sentences>" (the owner reads it)');
    const tree = await this.gateway.tree(id);
    const top = new Set(tree.top);
    const inside = tasks.find(task => !top.has(task));
    if (inside !== undefined)
      refuse(
        `${formatTaskRef({ id: inside })} is not a top task of ${topicReference(id)}: a split moves top tasks, and their children follow`,
      );
    const words = await this.gateway.topicWords(id);
    const asked = splitAgendaTitle(words.title, title);
    if ((await this.gateway.openAgendaTitles(id)).includes(asked)) {
      this.output.success(`already asked: “${asked}” is open on ${topicReference(id)}`);
      return;
    }
    const names = tasks.map(task => formatTaskRef({ id: task })).join(' ');
    const body = AgendaCreateSchema.safeParse({
      agenda: {
        title: asked,
        topic: id,
        premise: why,
        context: words.premise,
        whereWeAre: `${tree.counts.open} tasks are open on “${words.title}”. I suggest moving ${names} (and what is under them) to a new topic, “${title}”.`,
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: SPLIT_YES, label: 'Split', detail: 'move them to the new topic' },
                { id: SPLIT_NOT_NOW, label: 'Not now', detail: 'leave everything where it is' },
              ],
              recommended: SPLIT_YES,
              why,
            },
            after: `On Split I make “${title}” and move ${names} to it; dependencies between topics stay. On Not now nothing changes.`,
          },
        ],
        links: { tasks, artifacts: [] },
      },
      urgency: 1,
      // The machine's own rule raises this question, so it passes the near check with its own reason (a ferret has no such way round).
      newItem: { reason: `split of ${topicReference(id)} into “${title}”`.slice(0, 240) },
    });
    if (!body.success) refuse(`that suggestion is not usable: ${body.error.issues[0]?.message ?? 'unknown problem'}`);
    const raised = await this.gateway.raiseAgenda(body.data, crypto.randomUUID());
    this.output.success(
      options.json
        ? asJson({ agenda: raised.id, title: asked, tasks })
        : `asked the owner (${askReference(raised.id)}): ${asked}\nwhen they say Split: ${this.binary} topic move ${topicReference(id).slice(1)} ${names} --to <new topic> --agenda ${raised.id}`,
    );
  }

  /** Moves the named top tasks onto `--to`. A ferret names the agenda the owner said Split to; the owner needs none. */
  async move(topic: string, named: readonly string[], options: MoveOptions): Promise<void> {
    const id = requireTopic(topic, 'the topic');
    const tasks = requireTasks(named);
    if (options.to === undefined) refuse('name the topic they go to: --to T13 (make it first: fy topic new)');
    const request: TopicMoveRequest = {
      to: requireTopic(options.to, '--to'),
      tasks: [...tasks],
      ...(options.agenda === undefined ? {} : { agenda: requireAsk(options.agenda, '--agenda') }),
    };
    const moved = await this.gateway.move(id, request);
    this.output.success(options.json ? asJson(moved) : renderMove(moved));
  }
}
