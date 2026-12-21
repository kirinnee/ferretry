import { z } from 'zod';
import {
  type CopyMeta,
  CopyMetaSchema,
  type PasteRuleCreate,
  PasteRuleCreateSchema,
  type PasteRuleList,
  PasteRuleListSchema,
  type PasteRuleSettings,
  PasteRuleSettingsSchema,
  type PasteRuleSettingsView,
  PasteRuleSettingsViewSchema,
  type PasteRuleStaged,
  PasteRuleStagedSchema,
  type PasteRuleStageView,
  PasteRuleStageViewSchema,
} from '../../../contract/routes/index.ts';
import { callDaemon } from '../../shell.ts';
import type { CopyApiClient, ICopyGateway } from './ports.ts';

const CopiesSchema = z.strictObject({ copies: z.array(CopyMetaSchema) });
const RemovedSchema = z.strictObject({ removed: z.literal(true) });

/**
 * Speaks the secure-copy routes as the person at this machine, through the plugin's generated client (which never
 * sends a ferret's credential): approving pastes is the owner's. Every reply is parsed against the contract; none of
 * them has a field for a value.
 */
export class ProtocolCopyGateway implements ICopyGateway {
  constructor(private readonly client: CopyApiClient) {}

  async copies(sessionId: string): Promise<readonly CopyMeta[]> {
    const listed = await callDaemon(this.client, 'GET /v1/ferrets/:ferretId/copies', {
      params: { ferretId: sessionId },
    });
    return CopiesSchema.parse(listed).copies;
  }

  async rules(): Promise<PasteRuleList> {
    return PasteRuleListSchema.parse(await callDaemon(this.client, 'GET /v1/copy-rules'));
  }

  async ruleSettings(): Promise<PasteRuleSettingsView> {
    return PasteRuleSettingsViewSchema.parse(await callDaemon(this.client, 'GET /v1/copy-rules/settings'));
  }

  async changeRuleSettings(settings: PasteRuleSettings): Promise<PasteRuleSettings> {
    return PasteRuleSettingsSchema.parse(
      await callDaemon(this.client, 'PUT /v1/copy-rules/settings', { body: PasteRuleSettingsSchema.parse(settings) }),
    );
  }

  async stageRule(rule: PasteRuleCreate): Promise<PasteRuleStaged> {
    return PasteRuleStagedSchema.parse(
      await callDaemon(this.client, 'POST /v1/copy-rules/stages', { body: PasteRuleCreateSchema.parse(rule) }),
    );
  }

  async stageProfileTargets(): Promise<PasteRuleStaged> {
    return PasteRuleStagedSchema.parse(await callDaemon(this.client, 'POST /v1/copy-rules/settings/stages'));
  }

  async ruleStage(stage: string): Promise<PasteRuleStageView> {
    return PasteRuleStageViewSchema.parse(
      await callDaemon(this.client, 'GET /v1/copy-rules/stages/:stage', { params: { stage } }),
    );
  }

  async removeRule(id: string): Promise<void> {
    RemovedSchema.parse(await callDaemon(this.client, 'DELETE /v1/copy-rules/:ruleId', { params: { ruleId: id } }));
  }
}
