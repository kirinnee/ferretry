import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  FERRET_SETTINGS_REQUEST_ID_HEADER,
  type FerretSettingsChange,
  FerretSettingsChangeSchema,
  type FerretSettingsReceipt,
  FerretSettingsReceiptSchema,
} from '../../../contract/ferret-settings.ts';

/** The route the settings door is, as the manifest declares it. */
export const FERRET_SETTINGS_ROUTE = 'POST /v1/ferrets/:ferretId/settings';

export interface IFerretSettingsGateway {
  change(ferret: string, change: FerretSettingsChange): Promise<FerretSettingsReceipt>;
}

/**
 * Speaks the settings route through the shell's guarded client. Every call carries a fresh request id, which the daemon
 * refuses while an earlier call under it is still in progress; both directions are parsed, never cast.
 */
export class ClientFerretSettingsGateway implements IFerretSettingsGateway {
  constructor(
    private readonly client: PluginClient,
    private readonly mintRequestId: () => string,
  ) {}

  async change(ferret: string, change: FerretSettingsChange): Promise<FerretSettingsReceipt> {
    const body = FerretSettingsChangeSchema.parse(change);
    const answer = await this.client.call<unknown>(FERRET_SETTINGS_ROUTE, {
      params: { ferretId: ferret },
      body,
      headers: { [FERRET_SETTINGS_REQUEST_ID_HEADER]: this.mintRequestId() },
    });
    return FerretSettingsReceiptSchema.parse(answer);
  }
}
