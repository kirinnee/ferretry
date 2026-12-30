import type { PluginClient } from '@ferretry/kernel/manifest';
import { RuntimeCatalogSchema, WITH_NAMES, loginsFrom, runtimeWords } from '@ferretry/plugin-runtimes/contract';
import { setConfigKey } from '@ferretry/std/yaml';
import { z } from 'zod';
import {
  type ProjectInfo,
  ProjectSettingsSchema,
  projectSettingsPath,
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
import type { AskedChange, LinkGateway } from './project-links.ts';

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

const GitAccountRowSchema = z.looseObject({
  id: z.string().min(1),
  login: z.string().min(1),
  host: z.string().min(1).optional(),
});
const FileViewSchema = z.looseObject({ exists: z.boolean(), text: z.string(), etag: z.string().min(1) });

/** The name of a Git account: its login, and the host when it is not the usual one (as Git accounts says it). */
const accountNameOf = (row: { readonly login: string; readonly host?: string | undefined }): string =>
  row.host === undefined || row.host === 'github.com' ? row.login : `${row.login} on ${row.host}`;

/**
 * What `fy project link` and `fy project show` read and write beyond the registry, by the routes the app uses: Runtimes' and Logins' lists
 * (for the words of a runtime), Git accounts' list, the project's own settings file, and the kernel's settings ask. Another plugin that is off
 * answers `undefined`, never an empty list.
 */
export class ClientLinkGateway implements LinkGateway {
  constructor(private readonly client: PluginClient) {}

  async runtimes() {
    const runtimes = RuntimeCatalogSchema.parse(
      await this.client.call<unknown>('GET /v1/runtimes', { query: WITH_NAMES }),
    ).runtimes;
    // Whose login each is: a read that fails names every runtime from the runtime itself.
    const logins = await this.client.call<unknown>('GET /v1/logins').then(loginsFrom, () => loginsFrom(null));
    const words = runtimeWords(runtimes, logins);
    return runtimes.map(runtime => {
      const each = words.get(runtime.name);
      return {
        name: runtime.name,
        words: each === undefined ? runtime.name : each.who === undefined ? each.name : `${each.name} (${each.who})`,
      };
    });
  }

  async gitAccounts() {
    const rows = z.array(GitAccountRowSchema).parse(await this.client.call<unknown>('GET /v1/git-accounts'));
    return rows.map(row => ({ id: row.id, name: accountNameOf(row) }));
  }

  private async file(project: ProjectInfo) {
    return FileViewSchema.parse(
      await this.client.call<unknown>('GET /v1/config/file', { query: { path: projectSettingsPath(project.id) } }),
    );
  }

  async runtimeOf(project: ProjectInfo) {
    const view = await this.file(project);
    if (!view.exists) return undefined;
    const parsed = ProjectSettingsSchema.safeParse(Bun.YAML.parse(view.text) ?? {});
    return parsed.success ? parsed.data.defaults?.runtime : undefined;
  }

  async setRuntime(project: ProjectInfo, runtime: string) {
    const view = await this.file(project);
    const text = setConfigKey(view.exists ? view.text : '', 'defaults', { runtime });
    await this.client.call<unknown>('PUT /v1/config/file', {
      body: { path: projectSettingsPath(project.id), text, etag: view.etag },
    });
  }

  async setAccounts(project: ProjectInfo, accounts: readonly string[]) {
    await this.client.call<unknown>('PUT /v1/projects/:id/accounts', {
      params: { id: project.id },
      body: { accounts },
    });
  }

  async ask(changes: readonly AskedChange[], why: string) {
    const answer = z
      .looseObject({ text: z.string().min(1) })
      .parse(await this.client.tool?.('config_ask', { changes, why }));
    return answer.text;
  }
}
