/**
 * The card of a setting a ferret changed on the computer: it says what the file says, on every device and on every day, and
 * writes only on the person's press, one key, against the file as it is at that moment.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { settable, settingMark } from '@ferretry/kernel/manifest';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { ComputerSettingCard } from '../../../../app/setting-cards/computer-card.tsx';
import type { ChangedSetting } from '../../../../app/setting-cards/computer-lines.ts';
import { fakeClient, refusal } from '../../../support/app/fake-client.ts';
import { AT_ONCE, DEPTH, ROUTING } from './card-kit.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const draw = async (text: string, settings: readonly ChangedSetting[], state = 'ok', told?: true) => {
  const file = { text, state, version: 1, refuses: false };
  const client = fakeClient({
    'GET /v1/config/file': () => {
      if (file.refuses) throw refusal(403, 'locked', 'Unlock this computer first');
      return { path: 'packs.yaml', text: file.text, state: file.state, etag: `e${String(file.version)}` };
    },
    'PUT /v1/config/file': ({ body }) => {
      const sent = body as { readonly text: string; readonly etag: string };
      if (sent.etag !== `e${String(file.version)}`)
        throw refusal(409, 'config_conflict', 'it changed since it was read');
      file.text = sent.text;
      file.version += 1;
      return { path: 'packs.yaml', etag: `e${String(file.version)}`, outcome: 'applied' };
    },
  });
  const view = await mount(
    <ConversationClientProvider client={client}>
      <ComputerSettingCard
        change={{ key: 'k', file: 'packs.yaml', settings, ...(told === undefined ? {} : { told }) }}
      />
    </ConversationClientProvider>,
  );
  mounted.push(view);
  await interact(settle);
  const button = (): HTMLButtonElement | null => view.container.querySelector('button');
  return {
    file,
    client,
    view,
    button,
    text: () => view.container.textContent ?? '',
    kind: () => view.container.querySelector<HTMLElement>('[data-setting-card]')?.dataset['settingCard'],
    press: () =>
      interact(async () => {
        button()?.click();
        await settle();
      }),
    /** Somebody else writes the file; the daemon says that it moved. */
    moved: (next: string, nextState = 'ok') =>
      interact(async () => {
        Object.assign(file, { text: next, state: nextState, version: file.version + 1 });
        client.emit('kernel.config-changed', { plugin: 'packs', path: 'packs.yaml', state: 'valid', etag: 'x' });
        await settle();
      }),
    puts: () => client.callsTo('PUT /v1/config/file'),
  };
};

const FILE = '# mine\nlimits:\n  interactiveChildren: 3\n  maxDepth: 2\n';
const lowered: ChangedSetting = { here: AT_ONCE, value: '3', old: '5' };

describe('ComputerSettingCard', () => {
  test('says what is so now and what was; drawn, it writes nothing', async () => {
    const card = await draw(FILE, [lowered]);
    expect(card.text()).toContain('This computer');
    expect(card.text()).toContain('3was 5');
    expect(card.button()?.textContent).toBe('Undo: back to 5');
    expect(card.puts()).toEqual([]);
  });

  test('Undo writes that one key, keeps the rest, and the card says so', async () => {
    const card = await draw(FILE, [lowered]);
    await card.press();
    expect(card.file.text).toBe(FILE.replace('Children: 3', 'Children: 5'));
    expect(card.text()).toContain('Back at 5.');
    expect(card.button()).toBeNull();
    expect(document.activeElement?.getAttribute('data-setting-card')).toBe('still');
  });

  test('a long old value stands in the box, not in the button: that would be wider than a phone', async () => {
    const decl = settable('usage.zone', {
      where: 'computer',
      stored: { file: 'packs.yaml', key: ['zone'] },
      title: 'Time zone',
      says: [],
      value: { kind: 'named', maxLength: 60 },
    });
    const old = 'America/Argentina/ComodRivadavia';
    const card = await draw('zone: UTC\n', [{ here: { ...AT_ONCE, decl }, value: 'UTC', old }]);
    expect(card.text()).toContain(`was ${old}`);
    expect(card.button()?.textContent).toBe('Undo');
  });

  test('a press keeps the height the card had: the chat under it does not jump', async () => {
    const { view, press, text } = await draw(FILE, [lowered]);
    const card = view.container.querySelector<HTMLElement>('[data-setting-card]') as HTMLElement;
    expect(card.style.minHeight).toBe('');
    card.getBoundingClientRect = () => ({ height: 152 }) as DOMRect;
    await press();
    expect(text()).toContain('Back at 5.');
    expect(card.style.minHeight).toBe('152px');
  });

  test('a key that was not there goes again', async () => {
    const card = await draw(FILE, [{ ...lowered, old: null }]);
    expect(card.button()?.textContent).toBe('Undo: back to 20');
    await card.press();
    expect(card.file.text).toBe(FILE.replace('  interactiveChildren: 3\n', ''));
  });

  test('changed again since, here or anywhere: said at once, and there is no Undo', async () => {
    const card = await draw(FILE, [lowered]);
    await card.moved(FILE.replace('Children: 3', 'Children: 8'));
    expect(card.text()).toContain('Now 8: it was changed again since.');
    expect(card.button()).toBeNull();
  });

  test('a change only a printed line tells of: drawn when the file says the same, and it stays after Undo', async () => {
    const text = 'routing:\n  prompt: "plans: B"\n';
    const change: ChangedSetting = { here: ROUTING, value: undefined, mark: settingMark('plans: B'), old: 'plans: A' };
    const card = await draw(text, [change], 'ok', true);
    expect(card.button()?.textContent).toBe('Undo');
    await card.press();
    expect(card.file.text).toContain('plans: A');
    expect(card.text()).toContain('The old text is back.');
  });

  test('a printed line the file does not bear out draws nothing', async () => {
    const card = await draw(FILE.replace('Children: 3', 'Children: 8'), [lowered], 'ok', true);
    expect(card.text()).toBe('');
  });

  test('a text changed again in the moment of the press is not written over', async () => {
    const change: ChangedSetting = { here: ROUTING, value: undefined, mark: settingMark('plans: B'), old: 'plans: A' };
    const card = await draw('routing:\n  prompt: "plans: B"\n', [change], 'ok', true);
    Object.assign(card.file, { text: 'routing:\n  prompt: "plans: C"\n', version: 2 });
    await card.press();
    expect(card.puts()).toEqual([]);
  });

  test('changed in the moment of the press: nothing is written over it', async () => {
    const card = await draw(FILE, [lowered]);
    Object.assign(card.file, { text: FILE.replace('Children: 3', 'Children: 8'), version: 2 });
    await card.press();
    expect(card.puts()).toEqual([]);
    expect(card.view.container.querySelector('[role="alert"]')?.textContent).toContain('changed again');
    expect(card.text()).toContain('Now 8');
  });

  test('a change that waits is not said to be in effect, and is not undone over', async () => {
    const card = await draw(FILE, [lowered], 'pending');
    expect(card.kind()).toBe('waits');
    expect(card.text()).toContain('waits for you');
    expect(card.button()).toBeNull();
    await card.moved(FILE.replace('Children: 3', 'Children: 5'));
    expect(card.text()).toContain('Back at 5.');
    expect(card.text()).not.toContain('waits for you');
  });

  test('another change that began to wait before the press stops the Undo', async () => {
    const card = await draw(FILE, [lowered]);
    card.file.state = 'pending';
    await card.press();
    expect(card.puts()).toEqual([]);
    expect(card.text()).toContain('Nothing was put back');
  });

  test('a device that may not read it says so and changes nothing; the press may ask for the passkey', async () => {
    const card = await draw(FILE, [lowered]);
    card.file.refuses = true;
    await card.moved(FILE);
    expect(card.text()).toContain('could not read it');
    card.file.refuses = false;
    await card.press();
    expect(card.client.callsTo('GET /v1/config/file').at(-1)?.quiet).toBe(false);
    expect(card.text()).toContain('was 5');
  });

  test('several settings are put back in one save', async () => {
    const card = await draw(FILE, [lowered, { here: DEPTH, value: '2', old: '4' }]);
    expect(card.text()).toContain('2 settings');
    await card.press();
    expect(card.puts()).toHaveLength(1);
    expect(card.file.text).toBe(FILE.replace('Children: 3', 'Children: 5').replace('Depth: 2', 'Depth: 4'));
  });

  test('a text shows both versions before an Undo; one whose old words are lost offers none', async () => {
    const text = 'routing:\n  prompt: use A\n';
    const card = await draw(text, [{ here: ROUTING, value: 'use A', old: 'use B' }]);
    expect([...card.view.container.querySelectorAll('details')].map(each => each.textContent)).toEqual([
      'The text nowuse A',
      'The old textuse B',
    ]);
    expect(card.button()?.textContent).toBe('Undo');
    const lost = await draw(text, [{ here: ROUTING, value: 'use A', old: undefined }]);
    expect(lost.button()).toBeNull();
    expect(lost.text()).toContain('there is no Undo');
  });
});
