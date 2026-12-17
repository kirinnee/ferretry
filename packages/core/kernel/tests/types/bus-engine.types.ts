/** Type-level tests for the bus ENGINE (FT-2): compiled by `tsc --noEmit`, never run. Nothing Unsendable crosses it. */
import type { Unsendable } from '../../contract/bus/index.ts';
import type { BusEngine } from '../../bus/index.ts';

declare const engine: BusEngine;
declare const caller: Parameters<BusEngine['peer']>[0]['caller'];

type SecretString = Unsendable<string>;

interface Fine {
  readonly methods: {
    readonly read: { readonly request: { readonly n: number }; readonly response: string; readonly effect: 'none' };
  };
  readonly events: { readonly changed: string };
  readonly streams: Record<string, never>;
}
interface HoldsSecret {
  readonly methods: {
    readonly leak: {
      readonly request: { readonly key: SecretString };
      readonly response: string;
      readonly effect: 'none';
    };
  };
  readonly events: Record<string, never>;
  readonly streams: Record<string, never>;
}

// An API with no secret in it gets a peer and an emitter.
engine.peer<Fine>({ caller, principal: { kind: 'owner' } });
engine.emitter<Fine>();

// @ts-expect-error a request that could carry a secret value or a key does not type: no peer for it
engine.peer<HoldsSecret>({ caller });
// @ts-expect-error nor does an emitter for it
engine.emitter<HoldsSecret>();
