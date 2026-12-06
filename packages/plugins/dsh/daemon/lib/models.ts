import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import { DSH_DEFAULT_MODEL } from './home.ts';

/** The levels dsh's `reasoning_effort` option offers (read from `session/new` on 0.2.2-rc.5): a launch names one of these or none. */
export const DSH_EFFORTS = ['off', 'low', 'high', 'max'] as const;

/**
 * The models a dsh ferret may name. Metadata only: no status, credential store, provider call or Vault read. dsh's own
 * `deepseek-official` provider serves these two; the default is the one its ACP profile ships with (`--dump-config`).
 */
export const DSH_MODELS: HarnessRuntimeModels = {
  choices: [
    { id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', reasoning: true, variants: DSH_EFFORTS },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', reasoning: true, variants: DSH_EFFORTS },
  ],
  default: DSH_DEFAULT_MODEL,
};
