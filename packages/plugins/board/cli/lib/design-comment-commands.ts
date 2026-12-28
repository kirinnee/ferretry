/** `fy task comments`: what the owner wrote on the pages of a design, and the ferret's answer to one of them. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type DesignComment,
  DesignCommentAnswerSchema,
  DesignCommentsAnswerSchema,
  formatTaskRef,
  type TaskId,
} from '../../contract/index.ts';
import { explainingRefusals } from './board-refusal.ts';
import { requireTaskRef } from './board-request.ts';
import { refuse } from './errors.ts';
import type { BoardOutput } from './ports.ts';

export interface DesignCommentGateway {
  list(id: string): Promise<readonly DesignComment[]>;
  answer(id: string, number: number, words: string): Promise<DesignComment | null>;
}

export class ClientDesignCommentGateway implements DesignCommentGateway {
  constructor(private readonly client: PluginClient) {}

  async list(id: string) {
    const params = { taskId: id };
    const heard = await this.client.call('GET /v1/board/tasks/:taskId/design/comments', { params });
    return DesignCommentsAnswerSchema.parse(heard).comments;
  }
  async answer(id: string, number: number, words: string) {
    const params = { taskId: id, number: String(number) };
    const heard = await this.client.call('POST /v1/board/tasks/:taskId/design/comments/:number/say', {
      params,
      body: { words },
    });
    return DesignCommentAnswerSchema.parse(heard).comment;
  }
}

export interface DesignCommentFlags {
  readonly answer?: string | undefined;
  readonly all?: boolean | undefined;
  readonly json?: boolean | undefined;
}

export class DesignCommentController {
  constructor(
    private readonly deps: {
      readonly gateway: DesignCommentGateway;
      readonly output: BoardOutput;
      readonly binary: string;
    },
  ) {}

  async comments(idText: string, words: string | undefined, flags: DesignCommentFlags): Promise<void> {
    const { id } = requireTaskRef(idText);
    if (flags.answer !== undefined) return await this.answer(id, flags.answer, words ?? '', flags);
    if (words !== undefined) refuse(`say which comment the words answer: --answer <number>`);
    const all = await explainingRefusals(async () => await this.deps.gateway.list(id));
    const shown = flags.all === true ? all : all.filter(each => each.state !== 'settled');
    if (flags.json === true) return this.deps.output.success(JSON.stringify({ comments: shown }, null, 2));
    const settled = all.length - shown.length;
    const rest = settled === 0 ? '' : ` ${String(settled)} settled: --all shows them.`;
    if (shown.length === 0) return this.deps.output.success(`${formatTaskRef({ id })} has no open comment.${rest}`);
    const open = shown.some(each => each.state === 'open');
    this.deps.output.success(
      [
        ...shown.map(each => commentText(id, each)),
        ...(open
          ? [`Answer one: ${this.deps.binary} task comments ${id} --answer <number> "what you did, or why not"`]
          : []),
        ...(rest === '' ? [] : [rest.trim()]),
      ].join('\n\n'),
    );
  }

  private async answer(id: TaskId, asked: string, words: string, flags: DesignCommentFlags): Promise<void> {
    const number = Number(asked);
    if (!Number.isInteger(number) || number < 1) refuse('--answer is the number of a comment');
    if (words.trim() === '') refuse(`say what you did, or why not: --answer ${asked} "..."`);
    const comment = await explainingRefusals(async () => await this.deps.gateway.answer(id, number, words));
    this.deps.output.success(
      flags.json === true
        ? JSON.stringify({ comment }, null, 2)
        : `Comment ${asked} on the design of ${formatTaskRef({ id })} is answered. The owner settles it.`,
    );
  }
}

const STATE = { draft: 'not sent', open: 'open', answered: 'answered', settled: 'settled' } as const;

const commentText = (id: TaskId, comment: DesignComment): string =>
  [
    `${String(comment.number)}. ${formatTaskRef({ id })}/${comment.page}${comment.heading === undefined ? '' : `, “${comment.heading}”`} (version ${String(comment.version)}, ${STATE[comment.state]})`,
    ...(comment.quote === undefined ? [] : [`   at: “${comment.quote.replaceAll(/\s+/gu, ' ')}”`]),
    ...comment.says.map(say => `   ${say.by === 'owner' ? 'owner' : 'ferret'}: ${say.words.replaceAll('\n', '\n   ')}`),
  ].join('\n');
