/**
 * THE OUTBOX HOST AS A VIEW: the shell mounts it once per paired machine; it draws nothing, offers the machine's background
 * client while mounted, and takes it back on unmount.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mount, type Mounted } from '@ferretry/app/testing';
import { agendaOutboxHost } from '../../../app/features/outbox/agenda-outbox-host.ts';
import { fleetIn } from '../../../app/lib/agenda-fleet.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

describe('the outbox host view', () => {
  it('draws nothing, offers its machine’s client while mounted, and withdraws it on unmount', async () => {
    const holder = {};
    const fleet = fleetIn(holder);
    const log: string[] = [];
    fleet.offerBackground = (daemon, client) => {
      log.push(`offer ${daemon} ${(client as { name?: string }).name}`);
      return () => void log.push(`withdraw ${daemon}`);
    };
    const View = agendaOutboxHost(holder);
    const client = { name: 'background' } as unknown as AgendaCall;
    mounted = await mount(<View daemon="daemon-a" client={client as never} />);
    expect(mounted.container.innerHTML).toBe('');
    expect(log).toEqual(['offer daemon-a background']);
    await mounted.unmount();
    mounted = undefined;
    expect(log).toEqual(['offer daemon-a background', 'withdraw daemon-a']);
    fleet.answers.outbox.stop();
  });
});
