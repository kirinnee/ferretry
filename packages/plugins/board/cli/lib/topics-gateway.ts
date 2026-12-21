/**
 * The topic routes as the plugin client speaks them: the board's three, and Asks' own two the suggestion of a split reads and writes
 * (`GET /v1/topics/:id`, `GET|POST /v1/agendas`). The client attaches the caller's own credential, so the raising ferret is never a
 * parameter, and every answer is parsed before anything above reads it.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { AgendaCreate } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { readDecisions, readTopicMove, readTopicTree, type TopicMoveRequest } from '../../contract/index.ts';
import type { TopicsGateway } from './topics-controller.ts';

const TopicWordsSchema = z.object({ topic: z.object({ title: z.string(), premise: z.string() }) });
const AgendasSchema = z.object({ agendas: z.array(z.object({ title: z.string() })) });
const RaisedSchema = z.object({ id: z.string() });

export class ClientTopicsGateway implements TopicsGateway {
  constructor(private readonly client: PluginClient) {}

  async tree(topic: string) {
    return readTopicTree(await this.client.call<unknown>('GET /v1/board/topics/:ask', { params: { ask: topic } }));
  }

  async move(topic: string, request: TopicMoveRequest) {
    return readTopicMove(
      await this.client.call<unknown>('POST /v1/board/topics/:ask/move', { params: { ask: topic }, body: request }),
    );
  }

  async decisions(topic?: string) {
    return readDecisions(
      await this.client.call<unknown>('GET /v1/board/work/decisions', {
        ...(topic === undefined ? {} : { query: { topic } }),
      }),
    );
  }

  async topicWords(topic: string) {
    return TopicWordsSchema.parse(await this.client.call<unknown>('GET /v1/topics/:id', { params: { id: topic } }))
      .topic;
  }

  async openAgendaTitles(topic: string) {
    const read = AgendasSchema.parse(
      await this.client.call<unknown>('GET /v1/agendas', { query: { topic, state: 'open' } }),
    );
    return read.agendas.map(agenda => agenda.title);
  }

  async raiseAgenda(body: AgendaCreate, requestId: string) {
    return RaisedSchema.parse(
      await this.client.call<unknown>('POST /v1/agendas', { body, headers: { 'x-fy-request-id': requestId } }),
    );
  }
}
