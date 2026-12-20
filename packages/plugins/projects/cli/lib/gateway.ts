import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  MoveProjectAnswerSchema,
  type MoveProjectRequest,
  MoveProjectRequestSchema,
  ProjectInfoSchema,
  ProjectListSchema,
  ProjectRegistrationSchema,
  ProjectRemovalPreviewSchema,
  type RegisterProjectRequest,
  RegisterProjectRequestSchema,
  RemoveProjectAnswerSchema,
  type RemoveProjectRequest,
  RemoveProjectRequestSchema,
} from '../../contract/index.ts';
import type { ProjectGateway } from './project-controller.ts';

/**
 * The project registry routes of the daemon API; the only place `fy project` knows a route key. Requests and answers
 * are parsed with the contract's schemas, as today's gateway did, so a daemon that answers otherwise is an error.
 */
export class ClientProjectGateway implements ProjectGateway {
  constructor(private readonly client: PluginClient) {}

  async projects() {
    return ProjectListSchema.parse(await this.client.call<unknown>('GET /v1/projects'));
  }

  async register(request: RegisterProjectRequest) {
    return ProjectRegistrationSchema.parse(
      await this.client.call<unknown>('POST /v1/projects', { body: RegisterProjectRequestSchema.parse(request) }),
    );
  }

  async move(id: string, request: MoveProjectRequest) {
    return MoveProjectAnswerSchema.parse(
      await this.client.call<unknown>('POST /v1/projects/:id/move', {
        params: { id },
        body: MoveProjectRequestSchema.parse(request),
      }),
    );
  }

  async archive(id: string) {
    return ProjectInfoSchema.parse(
      await this.client.call<unknown>('POST /v1/projects/:id/archive', { params: { id } }),
    );
  }

  async unarchive(id: string) {
    return ProjectInfoSchema.parse(
      await this.client.call<unknown>('POST /v1/projects/:id/unarchive', { params: { id } }),
    );
  }

  async removalPreview(id: string) {
    return ProjectRemovalPreviewSchema.parse(
      await this.client.call<unknown>('GET /v1/projects/:id/removal', { params: { id } }),
    );
  }

  async remove(id: string, request: RemoveProjectRequest) {
    return RemoveProjectAnswerSchema.parse(
      await this.client.call<unknown>('DELETE /v1/projects/:id', {
        params: { id },
        body: RemoveProjectRequestSchema.parse(request),
      }),
    );
  }
}
