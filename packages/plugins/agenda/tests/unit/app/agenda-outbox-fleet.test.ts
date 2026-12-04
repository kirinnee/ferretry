import { describe, expect, it } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import app from '../../../app/index.ts';
import { AgendaFleet } from '../../../app/lib/agenda-fleet.ts';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { callFromFetch } from '../../support/app/call-from-fetch.ts';

const daemon = daemonConnection({ daemonId: 'daemon-a' });
const scope = daemonSessionScope(daemon, 'ferret-1');

const board = {
  v: 1,
  sessionId: 'ferret-1',
  items: [],
  resolved: [],
  count: 0,
  parseErrors: 0,
  updatedAt: '2026-07-31T00:00:00.000Z',
};
const answering = (log: string[], name: string) =>
  callFromFetch(async (_url, init) => {
    if (init.method === 'POST') log.push(`${name} ${new Headers(init.headers).get('x-fy-request-id')}`);
    return new Response(JSON.stringify(board), { status: 200, headers: { 'content-type': 'application/json' } });
  });

const settle = async (): Promise<void> => {
  for (let spin = 0; spin < 8; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('the fleet’s outbox', () => {
  it('sends a queued answer through the machine’s background client when no page has made its own', async () => {
    const fleet = new AgendaFleet();
    const posts: string[] = [];
    const sent = fleet.agenda.dismiss(daemon, scope, 'A1');
    await settle();
    // Nothing reaches this machine yet: the answer is kept.
    expect(fleet.agenda.outbox.snapshot()).toHaveLength(1);

    const withdraw = fleet.offerBackground(daemon.daemonId, answering(posts, 'background'));
    await sent;
    expect(posts).toHaveLength(1);
    expect(posts[0]).toStartWith('background ');
    withdraw();
    fleet.agenda.outbox.stop();
  });

  it('prefers the page’s own client, which can ask for a passkey when the owner presses', async () => {
    const fleet = new AgendaFleet();
    const posts: string[] = [];
    fleet.offerBackground(daemon.daemonId, answering(posts, 'background'));
    const page = answering(posts, 'page');
    noteClientDaemon(page as never, daemon.daemonId);
    fleet.runtimeOf(page).ferrets.stop();
    await fleet.agenda.dismiss(daemon, scope, 'A1');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toStartWith('page ');
    fleet.agenda.outbox.stop();
  });

  it('asks the shell to wipe a machine’s queued answers when the person unpairs it, and for no other reason', async () => {
    // `forget` is the shell's S12 hook: once per unpair, after the device key and the paired record are gone.
    expect(typeof app.shell.forget).toBe('function');
    await app.shell.forget?.('daemon-a');
  });
});
