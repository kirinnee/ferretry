import { run, runAsync, render } from '@ferretry/app/testing';
import { CopyButton } from '@ferretry/app/ui';
import { describe, expect, test } from 'bun:test';
import type { ComponentProps } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { NotSentNotice } from '../../../../app/chat/not-sent-notice.tsx';

/** The first message that never went out, on its ferret's page. Made-up words only. */
const WAIT = 'GET /v1/ferrets/:ferretId/start-wait';
const WORDS = 'GET /v1/ferrets/:ferretId/handoffs/:name';
const RESUME = 'POST /v1/ferrets/:ferretId/resume';
const DROP = 'DELETE /v1/ferrets/:ferretId/first-message';
const words = { name: 'turn-1', message: 'Water the garden.\n\nThen the shed.', attachments: [] as object[] };

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('');

/** A machine whose answers a test changes; every call made is kept. */
const machine = (answers: Record<string, () => unknown> = {}) => {
  const calls: [string, unknown][] = [];
  const told: Record<string, () => unknown> = {
    [WAIT]: () => ({ messageNotSent: true }),
    [WORDS]: () => words,
    [RESUME]: () => ({ id: 'f1' }),
    [DROP]: () => ({ dropped: true }),
    ...answers,
  };
  const call = async (route: string, init: unknown) => {
    calls.push([route, init]);
    return await told[route]?.();
  };
  return { calls, told, client: { call } as never };
};
const draw = async (
  each: ReturnType<typeof machine>,
  props: Partial<ComponentProps<typeof NotSentNotice>> = {},
): Promise<ReturnType<typeof render>> => {
  const page = render(
    <NotSentNotice canControl client={each.client} daemon="d1" ferret="f1" moves="stopped" {...props} />,
  );
  await runAsync(async () => undefined);
  return page;
};
const said = (page: ReturnType<typeof render>): string => page.root.findAllByType('p').map(textOf).join('|');
const button = (page: ReturnType<typeof render>, label: string) =>
  page.root.findAllByType('button').find(each => textOf(each).startsWith(label));
const press = async (page: ReturnType<typeof render>, label: string) => {
  const found = button(page, label);
  if (found === undefined) throw new Error(`there is no button ${label}`);
  await runAsync(async () => void found.props.onClick());
};

describe('NotSentNotice', () => {
  test('shows the words whole, copies what it shows, and sends them by name, never the words themselves', async () => {
    const each = machine();
    const page = await draw(each);
    expect(said(page)).toBe('Your message was not sent.');
    expect(textOf(page.root)).toContain(words.message);
    expect(page.root.findByType(CopyButton).props.text).toBe(words.message);
    await press(page, 'Send it now');
    expect(each.calls.at(-1)).toEqual([RESUME, { params: { ferretId: 'f1' }, body: { firstMessage: true } }]);
    expect(page.toJSON()).toBeNull();
  });

  test('says nothing where the machine says nothing: sent, an older machine, a refusal, words that cannot be read', async () => {
    const broken = () => {
      throw new Error('404');
    };
    const silent: Record<string, () => unknown>[] = [
      { [WAIT]: () => ({}) },
      { [WAIT]: () => ({ note: 'waits' }) },
      { [WAIT]: () => 'odd' },
      { [WAIT]: broken },
      { [WORDS]: broken },
    ];
    for (const answers of silent) expect((await draw(machine(answers))).toJSON()).toBeNull();
  });

  test('a message of another ferret, files that are gone, files by their names, and a reader who may only look', async () => {
    const each = machine({
      [WAIT]: () => ({ messageNotSent: true, filesLost: true }),
      [WORDS]: () => ({ ...words, attachments: [{ filename: 'plan.txt', mime: 'text/plain' }] }),
    });
    const page = await draw(each, { helper: true, canControl: false });
    expect(said(page)).toBe('Its first message was not sent. Its files are gone.');
    expect(textOf(page.root)).toContain('plan.txt');
    expect(button(page, 'Send it now')).toBeUndefined();
    expect(button(page, 'Throw away')).toBeUndefined();
  });

  test('one that may have arrived has no button that sends it again', async () => {
    const page = await draw(machine({ [WAIT]: () => ({ messageUnsure: true }) }));
    expect(said(page)).toBe('Your message may not have arrived. Look in the chat.');
    expect(button(page, 'Send it now')).toBeUndefined();
    expect(button(page, 'Throw away')).toBeDefined();
  });

  test('is thrown away only after a second press, and kept by the other', async () => {
    const each = machine();
    const page = await draw(each);
    await press(page, 'Throw away');
    await press(page, 'Keep it');
    expect(each.calls.some(([route]) => route === DROP)).toBe(false);
    await press(page, 'Throw away');
    await press(page, 'Throw it away');
    expect(each.calls.at(-1)).toEqual([DROP, { params: { ferretId: 'f1' } }]);
    expect(page.toJSON()).toBeNull();
  });

  test('two quick taps on “Throw away…” throw nothing away: the button stays in its place and keeps its width', async () => {
    const each = machine();
    const page = await draw(each);
    const labels = () =>
      page.root.findAllByProps({ className: 'kt-btn__label' }).map(at => [textOf(at), at.props['data-ghost']]);
    const place = () => page.root.findAllByType('button').findIndex(at => /^(Throw away|Keep it)/u.test(textOf(at)));
    const before = place();
    expect(labels()).toContainEqual(['Throw away…', 'Keep it']);
    await press(page, 'Throw away');
    expect(labels()).toContainEqual(['Keep it', 'Throw away…']);
    expect(place()).toBe(before);
    // The second tap lands on the very same button.
    const same = page.root.findAllByType('button')[before];
    await runAsync(async () => void same?.props.onClick());
    expect(each.calls.some(([route]) => route === DROP)).toBe(false);
    expect(button(page, 'Throw it away')).toBeUndefined();
    expect(textOf(page.root)).toContain(words.message);
  });

  test('a refusal is said, and the words stay as long as the machine has them', async () => {
    const each = machine({
      [RESUME]: () => {
        throw new Error('it could not be typed just now');
      },
    });
    const page = await draw(each);
    await press(page, 'Send it now');
    expect(textOf(page.root)).toContain('it could not be typed just now');
    expect(textOf(page.root)).toContain(words.message);
    // Another device had sent it: the words go from this page with the refusal.
    each.told[WAIT] = () => ({});
    await press(page, 'Send it now');
    expect(page.toJSON()).toBeNull();
  });

  test('asks again when the ferret moves, so words that another device sent go from here too', async () => {
    const each = machine();
    const page = await draw(each);
    each.told[WAIT] = () => ({});
    run(() => page.update(<NotSentNotice canControl client={each.client} daemon="d1" ferret="f1" moves="running" />));
    await runAsync(async () => undefined);
    expect(page.toJSON()).toBeNull();
  });

  test('an answer that comes after the page went away, or for another ferret, draws nothing', async () => {
    const late = Promise.withResolvers<unknown>();
    const each = machine({ [WAIT]: () => late.promise });
    const page = await draw(each);
    run(() => page.update(<NotSentNotice canControl client={each.client} daemon="d1" ferret="f2" moves="stopped" />));
    each.told[WAIT] = () => ({});
    await runAsync(async () => late.resolve({}));
    expect(page.toJSON()).toBeNull();
    await runAsync(async () => page.unmount());
  });
});
