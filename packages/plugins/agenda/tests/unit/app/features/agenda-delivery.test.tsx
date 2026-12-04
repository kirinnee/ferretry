import { describe, expect, it } from 'bun:test';
import {
  AgendaDelivery,
  AgendaDeliveryContext,
  deliveringIds,
  UNSAVED_WORDS,
} from '../../../../app/features/agenda/agenda-delivery.tsx';
import type { InboxAction } from '../../../../app/lib/agenda-answers.ts';
import { agendaItem } from '../../../support/app/agenda-inbox.tsx';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';

const undelivered = agendaItem('A5', {
  undelivered: {
    at: '2026-10-29T09:00:00.000Z',
    reason: 'The session was closed.',
    reply: { action: 'dismiss' },
  },
});

const pick = <T extends HTMLElement>(view: Mounted, selector: string, what: string): T =>
  must(view.container.querySelector<T>(selector), what);

describe('deliveringIds', () => {
  it('is every id held for the settle window or handed over and not yet proven', () => {
    expect(deliveringIds(null).size).toBe(0);
    const snapshot = { replies: { pending: ['A1'] }, delivery: { sending: ['A2'] } } as never;
    expect([...deliveringIds(snapshot)].sort()).toEqual(['A1', 'A2']);
  });
});

describe('AgendaDelivery', () => {
  it('says nothing for an item with no answer on its way and none lost', async () => {
    const view = await mount(<AgendaDelivery item={agendaItem('A5')} onAct={() => undefined} />);
    expect(view.container.querySelector('[data-agenda-delivery]')).toBeNull();
    await view.unmount();
  });

  it('says "Sending…" while the daemon holds the answer', async () => {
    const view = await mount(
      <AgendaDeliveryContext value={{ sending: new Set(['A5']) }}>
        <AgendaDelivery item={undelivered} onAct={() => undefined} />
      </AgendaDeliveryContext>,
    );
    expect(pick(view, '[data-agenda-delivery="sending"]', 'sending').textContent).toContain('Sending…');
    expect(view.container.querySelector('[data-agenda-retry]')).toBeNull();
    await view.unmount();
  });

  it('says "Queued — sends when the signal is back" while the outbox holds the answer for the signal', async () => {
    const view = await mount(
      <AgendaDeliveryContext value={{ sending: new Set(), queued: new Set(['A5']) }}>
        <AgendaDelivery item={agendaItem('A5')} onAct={() => undefined} />
      </AgendaDeliveryContext>,
    );
    expect(pick(view, '[data-agenda-delivery="queued"]', 'queued').textContent).toBe(
      'Queued — sends when the signal is back',
    );
    expect(view.container.querySelector('[data-agenda-retry]')).toBeNull();
    await view.unmount();
  });

  it('does not promise a durable queue for an answer this device could not store', async () => {
    const view = await mount(
      <AgendaDeliveryContext value={{ sending: new Set(), queued: new Set(['A5']), unsaved: new Set(['A5']) }}>
        <AgendaDelivery item={agendaItem('A5')} onAct={() => undefined} />
      </AgendaDeliveryContext>,
    );
    expect(pick(view, '[data-agenda-delivery="queued"]', 'queued').textContent).toBe(UNSAVED_WORDS);
    expect(UNSAVED_WORDS).toContain('not saved on this device');
    await view.unmount();
  });

  it('says "Sending…" once the queued answer is being sent (never both)', async () => {
    const view = await mount(
      <AgendaDeliveryContext value={{ sending: new Set(['A5']), queued: new Set(['A5']) }}>
        <AgendaDelivery item={agendaItem('A5')} onAct={() => undefined} />
      </AgendaDeliveryContext>,
    );
    expect(view.container.querySelector('[data-agenda-delivery="queued"]')).toBeNull();
    expect(pick(view, '[data-agenda-delivery="sending"]', 'sending').textContent).toContain('Sending…');
    await view.unmount();
  });

  it('names the ferret when the answer did not arrive, and Retry sends it again', async () => {
    const acts: InboxAction[] = [];
    const view = await mount(
      <AgendaDeliveryContext value={{ sending: new Set(), ferret: 'Johnnie' }}>
        <AgendaDelivery item={undelivered} onAct={action => acts.push(action)} />
      </AgendaDeliveryContext>,
    );
    const lost = pick(view, '[data-agenda-delivery="undelivered"]', 'lost');
    expect(lost.textContent).toContain("Your answer didn't reach Johnnie");
    expect(lost.textContent).toContain('The session was closed.');
    await interact(() => pick(view, '[data-agenda-retry]', 'Retry').click());
    expect(acts).toHaveLength(1);
    await view.unmount();
  });

  it('names the ferret from the card first, else "the ferret", and holds Retry while busy', async () => {
    const view = await mount(<AgendaDelivery busy ferret="Zoe" item={undelivered} onAct={() => undefined} />);
    expect(pick(view, '[data-agenda-delivery]', 'lost').textContent).toContain('reach Zoe');
    expect(pick<HTMLButtonElement>(view, '[data-agenda-retry]', 'Retry').disabled).toBe(true);
    await view.unmount();
    const bare = await mount(<AgendaDelivery item={undelivered} onAct={() => undefined} />);
    expect(pick(bare, '[data-agenda-delivery]', 'lost').textContent).toContain('reach the ferret');
    await bare.unmount();
  });
});
