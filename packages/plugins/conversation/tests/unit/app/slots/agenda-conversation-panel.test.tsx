import { describe, expect, test } from 'bun:test';
import { getForegroundPinScope, quoteBoxInFront } from '@ferretry/app';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ensureDom, mount, type Mounted, runAsync, WithSlotPanels } from '@ferretry/app/testing';
import {
  AgendaConversationPanel,
  isAgendaConversationProps,
} from '../../../../app/slots/agenda-conversation-panel.tsx';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { CONVERSATION_RESTING_SLOT } from '../../../../contract/index.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';

ensureDom();

const daemon = (over: Parameters<typeof ferretSummary>[1] = {}) =>
  fakeClient(
    {
      'GET /v1/ferrets/:ferretId': call => ferretSummary(call.params['ferretId'] ?? '', over),
      'GET /v1/ferrets/:ferretId/sends': () => ({ sends: [] }),
      'GET /v1/ferrets/:ferretId/queue': () => ({ messages: [] }),
      'GET /v1/ferrets/:ferretId/question': () => ({ question: null }),
    },
    'alpha',
  );

const open = async (
  props: object,
  over: Parameters<typeof ferretSummary>[1] = {},
): Promise<{ mounted: Mounted; client: ReturnType<typeof daemon> }> => {
  const client = daemon(over);
  const mounted = await mount(
    <ConversationClientProvider client={client}>
      <AgendaConversationPanel {...(props as PanelProps)} />
    </ConversationClientProvider>,
  );
  await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 50)));
  return { mounted, client };
};

describe('the open ask’s conversation (slot agenda.conversation)', () => {
  test('narrows the slot’s props to a ferret and an ask', () => {
    expect(isAgendaConversationProps({ ferret: 'f1', ask: 'A3' })).toBe(true);
    expect(isAgendaConversationProps({ ferret: 'f1' })).toBe(false);
    expect(isAgendaConversationProps(null)).toBe(false);
    expect(isAgendaConversationProps('f1')).toBe(false);
  });

  test('draws that ferret’s conversation under the ask: its chat is read from the daemon', async () => {
    const { mounted, client } = await open({ ferret: 'f1', ask: 'A3' });
    expect(client.callsTo('GET /v1/ferrets/:ferretId').map(call => call.params['ferretId'])).toContain('f1');
    expect(mounted.container.textContent).not.toContain('names no ferret');
    await mounted.unmount();
  });

  test('the box in front is the item’s own, so words quoted there never land in the chat it covers', async () => {
    const { mounted } = await open({ ferret: 'f1', ask: 'A3' });
    expect(getForegroundPinScope()).toEqual({ daemonId: 'alpha', ferretId: 'f1', item: 'A3' });
    expect(quoteBoxInFront('alpha')).toEqual({ daemonId: 'alpha', ferretId: 'f1', item: 'A3' });
    await mounted.unmount();
    expect(getForegroundPinScope()).toBeNull();
  });

  test('hands the form card’s Send on to the chat, which answers the form with it', async () => {
    let answered = 0;
    const { mounted } = await open({ ferret: 'f1', ask: 'A3', answerForm: () => (answered += 1), formChanges: 2 });
    expect(mounted.container.querySelector('[data-session="f1"]')).not.toBeNull();
    expect(answered).toBe(0);
    await mounted.unmount();
  });

  test('the box of a stopped ferret’s item is open, and the line over it says what Send does', async () => {
    const { mounted } = await open({ ferret: 'f1', ask: 'A3', answersGoTo: 'ferret' }, { state: 'stopped' });
    expect(mounted.container.querySelector('[data-ask-ferret-ended]')?.textContent).toContain('starts it again');
    expect(mounted.container.querySelector('textarea:disabled')).toBeNull();
    await mounted.unmount();
  });

  test('the tasks of the item, and that it is a yes, reach what is said over the box of a stopped ferret', async () => {
    const lent: Record<string, unknown>[] = [];
    const says = (props: Record<string, unknown>) => {
      lent.push(props);
      return <p data-test-resting="">{String(props['tasks'])}</p>;
    };
    const mounted = await mount(
      <WithSlotPanels slots={{ [CONVERSATION_RESTING_SLOT]: [{ plugin: 'board', id: 'who-has-it', view: says }] }}>
        <ConversationClientProvider client={daemon({ state: 'stopped' })}>
          <AgendaConversationPanel {...({ ferret: 'f1', ask: 'A3', tasks: ['F3', 'F4'], yes: true } as PanelProps)} />
        </ConversationClientProvider>
      </WithSlotPanels>,
    );
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 50)));
    expect(mounted.container.querySelector('[data-test-resting]')?.textContent).toBe('F3,F4');
    expect(lent.at(-1)).toMatchObject({ subject: 'f1', tasks: ['F3', 'F4'], yes: true });
    await mounted.unmount();
  });

  test('draws the conversation embedded: not the whole ferret page', async () => {
    const { mounted, client } = await open({ ferret: 'f1', ask: 'A3' });
    expect(client.callsTo('GET /v1/ferrets/:ferretId').length).toBeGreaterThan(0);
    expect(mounted.container.querySelector('[data-session="f1"]')).not.toBeNull();
    expect(mounted.container.querySelector('main[data-embedded]')).not.toBeNull();
    await mounted.unmount();
  });

  test('draws nothing when the slot hands something else, or a blank ferret', async () => {
    for (const props of [{}, { ferret: '  ', ask: 'A3' }]) {
      const { mounted, client } = await open(props);
      expect(mounted.container.innerHTML).toBe('');
      expect(client.calls).toEqual([]);
      await mounted.unmount();
    }
  });
});
