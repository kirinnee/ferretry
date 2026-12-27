import type {
  DirectSwitchConfirmed,
  DirectSwitchRequest,
  FerretId,
  HarnessDirectSwitch,
} from '@ferretry/core-ferrets/contract';
import type { AcpApi, AcpConfig } from './index.ts';

/** How one harness names its agent's options: the request in `session/set_config_option` names, and the answer back in Ferretry's. */
export interface AcpOptionNames {
  /** The options that carry this request, or `undefined` when the harness has no name for something it asks (it is restarted instead). */
  readonly to: (request: DirectSwitchRequest) => AcpConfig | undefined;
  /** What the agent's confirmed options mean in model and effort. */
  readonly from: (confirmed: AcpConfig) => DirectSwitchConfirmed;
}

/**
 * The direct switch of a harness whose ferrets run on the ACP runner: the model and effort are told to the live agent with
 * `session/set_config_option`, between turns, and what counts is what the agent returns. A runner without `setOptions`, an
 * agent that refuses or does not know the method, and a request the harness has no option name for all answer `restart`,
 * which Ferrets turns into a relaunch with the new model on the same conversation.
 */
export function acpDirectSwitch(acp: () => AcpApi | undefined, names: AcpOptionNames): HarnessDirectSwitch {
  return {
    async idle(ferret: FerretId) {
      const probe = await acp()?.setOptions?.(ferret, {});
      if (probe === undefined) return 'idle';
      return probe.kind === 'busy' ? 'busy' : probe.kind === 'unavailable' ? 'gone' : 'idle';
    },
    reported(ferret: FerretId) {
      const model = acp()?.agentModels?.(ferret)?.current;
      // In the harness's own words, as an answer to a change is.
      return model === undefined ? undefined : names.from({ model });
    },
    async apply(ferret: FerretId, request: DirectSwitchRequest) {
      const config = names.to(request);
      const runner = acp();
      if (config === undefined || runner?.setOptions === undefined) return { kind: 'restart' };
      const outcome = await runner.setOptions(ferret, config);
      if (outcome.kind === 'set') return { kind: 'set', confirmed: names.from(outcome.confirmed) };
      return outcome.kind === 'busy' ? { kind: 'busy' } : { kind: 'restart' };
    },
  };
}
