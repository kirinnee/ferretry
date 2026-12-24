/**
 * THE ROW THAT DRAWS THE SETTING CARDS: the reader and the card can both be right while no card stands in the chat, so this
 * mounts the row itself, over the settings the shell lists.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { type SettingAnswer, settingAnswerLine } from '@ferretry/kernel/manifest';
import type { ComponentProps } from 'react';
import { RowSlotProvider } from '../../../../app/chat/row-slots.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { RowSettingCard } from '../../../../app/setting-cards/setting-card.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { AT_ONCE } from './card-kit.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

/** As much of a shell as the list of settings reads: one plugin that declares one. */
const shell = {
  runtime: {
    surfaces: [{ id: 'packs', manifest: { id: 'packs', title: 'Packs', ui: { settables: [AT_ONCE.decl] } } }],
    client: () => undefined,
    subscribe: () => () => undefined,
    settingBindings: () => ({}),
  },
} as unknown as ComponentProps<typeof ShellContext.Provider>['value'];

const row = (command: string, printed: string): TranscriptEntry =>
  ({
    id: 'row-1',
    kind: 'tool',
    text: '',
    at: 1,
    tools: [{ key: 'call-1', use: { name: 'Bash', input: { command } }, result: { text: printed } }],
  }) as unknown as TranscriptEntry;

const draw = async (entry: TranscriptEntry): Promise<HTMLElement> => {
  const client = fakeClient({
    'GET /v1/config/file': () => ({
      path: 'packs.yaml',
      text: 'limits:\n  interactiveChildren: 3\n',
      state: 'ok',
      etag: 'e1',
    }),
  });
  const view = await mount(
    <ShellContext.Provider value={shell}>
      <ConversationClientProvider client={client}>
        <RowSlotProvider daemon="desk" ferret="f1">
          <RowSettingCard entry={entry} />
        </RowSlotProvider>
      </ConversationClientProvider>
    </ShellContext.Provider>,
  );
  mounted.push(view);
  await interact(async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return view.container;
};

const said = (answer: SettingAnswer): string => settingAnswerLine(answer);

describe('RowSettingCard', () => {
  test.each([
    ['a plain command', 'fy setting set helpers.at-once 3'],
    ['a command whose value came from the shell', 'fy setting set helpers.at-once "$(cat new.txt)"'],
    ['a script that ran it', './change.sh'],
  ])('draws what %s changed on the computer, with its Undo', async (_what, command) => {
    const container = await draw(row(command, said({ name: 'helpers.at-once', old: '5', value: '3' })));
    expect(container.textContent).toContain('Helpers at once');
    expect(container.querySelector('button')?.textContent).toBe('Undo: back to 5');
  });

  test('draws nothing for a row that changed nothing', async () => {
    expect((await draw(row('ls', 'fy-setting is a word here'))).childElementCount).toBe(0);
  });
});
