import { describe, expect, it } from 'bun:test';
import { AGENT_SCOPE_STEM, FLEET_SLICE_STEM } from '@ferretry/core-ferrets/contract';
import { agentScopeName, ferretSliceName, FLEET_SLICE, sessionOfSlice } from '../../../../daemon/lib/cgroups/scope.ts';

/**
 * Ferretry's own process-ending pair (Ferrets) recognise a ferret's own slice by the name Terminals gives it. Ferrets may
 * not import Terminals, so each spells the stem itself; this is the one place that proves both spell it the same.
 */
describe('the names Ferrets looks for in a ferret’s cgroup are the ones Terminals makes', () => {
  it('the fleet slice stem and one ferret’s slice, with an id that has a dash', () => {
    expect(FLEET_SLICE).toBe(`${FLEET_SLICE_STEM}.slice`);
    const slice = ferretSliceName('my0xcnl8-84336695');
    expect(slice).toBe(`${FLEET_SLICE_STEM}-my0xcnl8\\x2d84336695.slice`);
    expect(sessionOfSlice(slice)).toBe('my0xcnl8-84336695');
  });

  it('the agent scope prefix, for the harness and for a terminal', () => {
    expect(agentScopeName('my0xcnl8-84336695', 'abc')).toStartWith(`${AGENT_SCOPE_STEM}-`);
    expect(agentScopeName('my0xcnl8-84336695', 'tabc')).toStartWith(`${AGENT_SCOPE_STEM}-`);
  });
});
