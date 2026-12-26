import { describe, expect, test } from 'bun:test';
import { EMPTY_LEDGER } from '../../app/lib/client-ledger.ts';
import { flattenFlow, type PairedDaemon, stepsOf } from '../../app/lib/flatten.ts';
import manifest from '../../manifest.ts';
import type { StepView } from '../../contract/index.ts';

/** The three steps this order depends on, taken from the REAL manifest so a rename or a renumbering turns this red. */
describe('the tools page sits between "agents" and "sign-in"', () => {
  test('flatten puts agents, then host-tools, then sign-in', () => {
    const wanted = ['agents', 'host-tools', 'sign-in'];
    const steps = (manifest.onboarding ?? [])
      .filter(entry => wanted.includes(entry.id))
      .map(
        entry =>
          ({
            plugin: 'onboarding',
            id: entry.id,
            title: entry.title,
            order: entry.order,
            side: 'daemon',
            state: 'pending',
          }) as StepView,
      );
    const daemon: PairedDaemon = { id: 'fy_daemon_a', name: 'Studio', steps: [...steps].reverse() };
    const flow = flattenFlow({ journey: 'first-time', target: 'fy_daemon_a', daemons: [daemon], ledger: EMPTY_LEDGER });
    expect(stepsOf(flow.daemon).map(step => step.key)).toEqual([
      'onboarding.agents',
      'onboarding.host-tools',
      'onboarding.sign-in',
    ]);
  });
});
