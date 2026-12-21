import type { PluginClient } from '@ferretry/kernel/manifest';
import type { RegistryFindAnswer, RegistryFindOpened, RegistryFindQuery } from '../../../contract/index.ts';

/** Presentation port for `fy item`: what the terminal's output offers, narrowed to what these verbs write. */
export interface IItemOutput {
  /** One block of text to stdout. */
  report(message: string): void;
  setExitCode(code: number): void;
}

/** The two Find reads of the daemon (`GET /v1/registry-find`, `GET /v1/registry-find/:id`). */
export interface IItemGateway {
  find(query: Partial<Record<keyof RegistryFindQuery, string>>): Promise<RegistryFindAnswer>;
  open(id: string): Promise<RegistryFindOpened>;
}

export type ItemApiClient = Pick<PluginClient, 'call'>;
