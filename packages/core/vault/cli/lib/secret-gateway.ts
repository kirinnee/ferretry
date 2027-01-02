import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  PutSecretBodySchema,
  type PutSecretLimitsBody,
  type SecretLimitsResult,
  SecretLimitsResultSchema,
  RemovedSecretSchema,
  scopedKey,
  type SecretTarget,
  type SecretList,
  SecretListSchema,
  type SecretSummary,
  SecretSummarySchema,
  type SecretUseRequest,
  SecretUseRequestSchema,
  type SecretUseResult,
  SecretUseResultSchema,
} from '../../contract/index.ts';
import type { SecretGateway } from './secret-controller.ts';

/** The only client capability the gateway consumes. */
export type SecretApiClient = Pick<PluginClient, 'call'>;

/**
 * Speaks the secret routes `fy secret …` needs, through the plugin client. Both directions are parsed rather than
 * cast: a daemon that answered an error envelope or an older shape would otherwise surface as an undefined field deep
 * inside rendering instead of as a stated failure. NONE of the four answers carries a value.
 */
export class RouteSecretGateway implements SecretGateway {
  /** @param terminal the name of the terminal this is typed in, when it has one. */
  constructor(
    private readonly client: SecretApiClient,
    private readonly terminal?: string,
  ) {}

  async list(): Promise<SecretList> {
    return SecretListSchema.parse(await this.client.call('GET /v1/secrets'));
  }

  async put(name: string, value: string, target?: SecretTarget): Promise<SecretSummary> {
    return SecretSummarySchema.parse(
      await this.client.call('POST /v1/secrets', {
        body: PutSecretBodySchema.parse({ name, value, ...(target === undefined ? {} : { target }) }),
      }),
    );
  }

  async remove(name: string, target?: SecretTarget): Promise<void> {
    const key = target === undefined ? name : scopedKey(target, name);
    RemovedSecretSchema.parse(await this.client.call('DELETE /v1/secrets/:name', { params: { name: key } }));
  }

  async keep(name: string, ferret: string): Promise<void> {
    await this.client.call('POST /v1/secrets/:name/keep', {
      params: { name: scopedKey({ scope: 'ferret', id: ferret }, name) },
    });
  }

  async setLimits(name: string, body: PutSecretLimitsBody, target?: SecretTarget): Promise<SecretLimitsResult> {
    // The path names the STORED key, as DELETE does: the machine's plain name, or `project:<id>:NAME` / `ferret:<id>:NAME`.
    const key = target === undefined ? name : scopedKey(target, name);
    return SecretLimitsResultSchema.parse(
      await this.client.call('PUT /v1/secrets/:name/limits', { params: { name: key }, body }),
    );
  }

  async use(request: SecretUseRequest): Promise<SecretUseResult> {
    return SecretUseResultSchema.parse(
      await this.client.call('POST /v1/secrets/use', {
        body: SecretUseRequestSchema.parse(request),
        // A start in the command is of whoever holds this terminal, as a start typed here is (docs/pack-mode.md).
        ...(this.terminal === undefined ? {} : { query: { terminal: this.terminal } }),
      }),
    );
  }
}
