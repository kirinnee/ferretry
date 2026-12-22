import { agentControlSave } from '../lib/agent-control/save.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * The person's own save of "what agents may control" (`PATCH /v1/ferrets/agent-control`): the named switches only, through
 * the one config writer (docs/config-files.md, rule 3). The routes of every other file stay the kernel's.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const save = agentControlSave(f.kernel.config);
  return { routes: { 'PATCH /v1/ferrets/agent-control': async call => await save(call.request) } };
}

export default { id: 'agent-control', register } satisfies FerretsFeature;
