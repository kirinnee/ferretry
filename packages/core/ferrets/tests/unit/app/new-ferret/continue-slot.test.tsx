import { describe, expect, it } from 'bun:test';
import {
  type ContinuePick,
  NEW_FERRET_CONTINUE_SLOT,
  type NewFerretAccountSlotProps,
  type NewFerretContinueSlotProps,
} from '@ferretry/core-ferrets/contract';
import { WithSlotPanels } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { NewFerretPage } from '../../../../app/features/new-ferret/new-ferret-page.tsx';
import { initialContinueOf } from '../../../../app/views/new-ferret.tsx';
import { run, runAsync, render } from '../support/react.ts';
import { scripted, type Call } from '../support/client.ts';

const PICK: ContinuePick = {
  key: 'conversation:codex:c-77',
  harness: 'codex',
  conversation: 'c-77',
  source: { kind: 'pool', row: 'a'.repeat(64) },
  folder: '/work/api',
  title: 'Fix the api',
};

/** A stand-in for Conversation's list: one row, which puts a past conversation into the form through the slot's `onPick`. */
const stubList = (props: Record<string, unknown>): ReactNode => {
  const slot = props as unknown as NewFerretContinueSlotProps;
  return (
    <section data-continue-list="" data-picked={slot.picked ?? ''}>
      <button data-row="c-77" onClick={() => slot.onPick(PICK)} type="button">
        pick
      </button>
    </section>
  );
};

const page = (calls: Call[] = [], accountSlots: NewFerretAccountSlotProps[] = []) =>
  render(
    <WithSlotPanels
      slots={{ [NEW_FERRET_CONTINUE_SLOT]: [{ plugin: 'conversation', id: 'new-ferret-continue', view: stubList }] }}
    >
      <NewFerretPage
        AccountSlot={({ slot, fallback }) => {
          accountSlots.push(slot);
          return fallback;
        }}
        client={scripted({ 'GET /v1/ferrets': [], 'POST /v1/ferrets': { id: 'resumed' } }, calls)}
        daemon="daemon/a"
        onNavigate={() => undefined}
      />
    </WithSlotPanels>,
  );

const found = (view: ReturnType<typeof render>, predicate: (node: ReactTestInstance) => boolean): ReactTestInstance => {
  const node = view.root.findAll(predicate).at(0);
  if (node === undefined) throw new Error('missing element');
  return node;
};
const byId = (view: ReturnType<typeof render>, id: string): ReactTestInstance =>
  found(view, node => typeof node.type === 'string' && node.props.id === id);
/** The quiet link at the top right: "Continue a chat" while on a new one, "Start a new one" while choosing a conversation. */
const switchLink = (view: ReturnType<typeof render>): ReactTestInstance =>
  found(view, node => node.type === 'button' && node.props['data-new-ferret-switch'] !== undefined);
const NEW = 'Start a new one';
const CONTINUE = 'Continue a chat';
const choice = (view: ReturnType<typeof render>, text: string): ReactTestInstance => {
  const link = switchLink(view);
  // The link names the OTHER way: asking for "Continue a chat" is only possible while the page is on a new one.
  if (link.children.join('') !== text) throw new Error(`the link says "${link.children.join('')}", not "${text}"`);
  return link;
};
const nowOn = (view: ReturnType<typeof render>): string => String(switchLink(view).props['data-new-ferret-switch']);
const formHidden = (view: ReturnType<typeof render>): boolean =>
  found(view, node => node.props['data-new-ferret-form'] !== undefined).props.hidden === true;
const modeBox = (view: ReturnType<typeof render>): ReactTestInstance =>
  view.root.find(
    node =>
      typeof node.type !== 'string' && node.props.id === 'fy-new-ferret-mode' && Array.isArray(node.props.options),
  );
const typeInto = (view: ReturnType<typeof render>, id: string, value: string): void =>
  run(() => byId(view, id).props.onChange({ target: { value } }));

const pageHarness = () => ({ view: page() });

describe('the New ferret page and the continue slot', () => {
  it('opens on a new ferret with a quiet "Continue a chat" link, which takes the form\'s place with the list until one is picked', () => {
    const view = page();
    expect(nowOn(view)).toBe('new');
    expect(formHidden(view)).toBe(false);
    expect(view.root.findAllByProps({ 'data-continue-list': '' })).toHaveLength(0);
    run(() => choice(view, CONTINUE).props.onClick());
    expect(view.root.findAllByProps({ 'data-continue-list': '' })).toHaveLength(1);
    expect(nowOn(view)).toBe('continue');
    // The form is kept, only hidden: choosing a conversation is not leaving the page.
    expect(formHidden(view)).toBe(true);
    expect(byId(view, 'fy-new-ferret-prompt')).toBeTruthy();
    // And back: the list goes and the form is drawn again.
    run(() => choice(view, NEW).props.onClick());
    expect(view.root.findAllByProps({ 'data-continue-list': '' })).toHaveLength(0);
    expect(formHidden(view)).toBe(false);
  });

  it('keeps the typed words, name, model and mode through Continue and back', () => {
    const h = pageHarness();
    typeInto(h.view, 'fy-new-ferret-prompt', 'Port the page');
    typeInto(h.view, 'fy-new-ferret-title', 'Port it');
    typeInto(h.view, 'fy-new-ferret-model', 'opus');
    run(() => modeBox(h.view).props.onChange('interactive'));
    run(() => choice(h.view, CONTINUE).props.onClick());
    run(() => choice(h.view, NEW).props.onClick());
    expect(byId(h.view, 'fy-new-ferret-prompt').props.value).toBe('Port the page');
    expect(byId(h.view, 'fy-new-ferret-title').props.value).toBe('Port it');
    expect(byId(h.view, 'fy-new-ferret-model').props.value).toBe('opus');
    expect(modeBox(h.view).props.value).toBe('interactive');
  });

  it('opens with the list shown when the address asks for it (`?continue=1`: the Runtimes and setup links)', () => {
    expect(initialContinueOf('?continue=1')).toBe(true);
    expect(initialContinueOf('?agent=a&continue=1')).toBe(true);
    expect(initialContinueOf('')).toBe(false);
    expect(initialContinueOf('?continue=0')).toBe(false);
    const view = render(
      <WithSlotPanels
        slots={{ [NEW_FERRET_CONTINUE_SLOT]: [{ plugin: 'conversation', id: 'new-ferret-continue', view: stubList }] }}
      >
        <NewFerretPage
          AccountSlot={({ fallback }) => fallback}
          client={scripted({ 'GET /v1/ferrets': [] }, [])}
          daemon="daemon/a"
          initialContinue
          onNavigate={() => undefined}
        />
      </WithSlotPanels>,
    );
    expect(view.root.findAllByProps({ 'data-continue-list': '' })).toHaveLength(1);
    expect(nowOn(view)).toBe('continue');
  });

  it('draws no switch at all when nothing contributes a list', () => {
    const view = render(
      <NewFerretPage
        AccountSlot={({ fallback }) => fallback}
        client={scripted({ 'GET /v1/ferrets': [] }, [])}
        daemon="daemon/a"
        onNavigate={() => undefined}
      />,
    );
    expect(view.root.findAll(node => node.props['data-new-ferret-switch'] !== undefined)).toHaveLength(0);
  });

  it('a pick fills the folder, limits the runtime picker to its harness, and Start resumes THAT conversation', async () => {
    const calls: Call[] = [];
    const accountSlots: NewFerretAccountSlotProps[] = [];
    const view = page(calls, accountSlots);
    run(() => choice(view, CONTINUE).props.onClick());
    run(() => view.root.findByProps({ 'data-row': 'c-77' }).props.onClick());

    expect(byId(view, 'fy-new-ferret-folder').props.value).toBe('/work/api');
    expect(accountSlots.at(-1)?.harness).toBe('codex');
    // The list gives way to the form, and a one-line "Continuing" says which conversation is in it.
    expect(view.root.findAllByProps({ 'data-continue-list': '' })).toHaveLength(0);
    expect(found(view, node => node.props['data-new-ferret-picked'] === PICK.key)).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).toContain('Continuing: ');
    expect(JSON.stringify(view.toJSON())).toContain('Fix the api');

    // The auto|interactive choice is still the page's own, and Start is the ordinary start.
    typeInto(view, 'fy-new-ferret-runtime', 'codex-main');
    run(() => modeBox(view).props.onChange('interactive'));
    const create = found(view, node => node.type === 'button' && node.children.join('') === 'Start ferret');
    await runAsync(async () => create.props.onClick());
    expect(calls.find(call => call.route === 'POST /v1/ferrets')?.body).toMatchObject({
      runtime: 'codex-main',
      folder: '/work/api',
      mode: 'interactive',
      harnessConversation: 'c-77',
      conversationSource: PICK.source,
      // The pick's harness travels with the request, so the daemon refuses a runtime of the OTHER harness
      // (`runtime rt runs the claude-code harness, not codex`) even when the runtime field was typed by hand.
      harness: 'codex',
    });
  });

  it('a runtime typed for the OTHER harness is still sent with the picked harness, so the daemon can refuse the mismatch', async () => {
    const calls: Call[] = [];
    const view = page(calls, []);
    run(() => choice(view, CONTINUE).props.onClick());
    run(() => view.root.findByProps({ 'data-row': 'c-77' }).props.onClick());
    typeInto(view, 'fy-new-ferret-runtime', 'claude-main');
    typeInto(view, 'fy-new-ferret-prompt', 'carry on');
    const create = found(view, node => node.type === 'button' && node.children.join('') === 'Start ferret');
    await runAsync(async () => create.props.onClick());
    expect(calls.find(call => call.route === 'POST /v1/ferrets')?.body).toMatchObject({
      runtime: 'claude-main',
      harness: 'codex',
      harnessConversation: 'c-77',
    });
  });

  it('switching back to "Start a new one" clears the pick: no conversation is sent and no harness limits the picker', async () => {
    const calls: Call[] = [];
    const accountSlots: NewFerretAccountSlotProps[] = [];
    const view = page(calls, accountSlots);
    run(() => choice(view, CONTINUE).props.onClick());
    run(() => view.root.findByProps({ 'data-row': 'c-77' }).props.onClick());
    run(() => choice(view, NEW).props.onClick());
    expect(view.root.findAllByProps({ 'data-continue-list': '' })).toHaveLength(0);
    expect(accountSlots.at(-1)?.harness).toBeUndefined();
    typeInto(view, 'fy-new-ferret-runtime', 'claude-auto');
    typeInto(view, 'fy-new-ferret-folder', '/work/web');
    typeInto(view, 'fy-new-ferret-prompt', 'Go');
    const create = found(view, node => node.type === 'button' && node.children.join('') === 'Start ferret');
    await runAsync(async () => create.props.onClick());
    const body = calls.find(call => call.route === 'POST /v1/ferrets')?.body as Record<string, unknown>;
    expect(body).toMatchObject({ folder: '/work/web', runtime: 'claude-auto' });
    expect(body).not.toHaveProperty('harnessConversation');
    expect(body).not.toHaveProperty('conversationSource');
    expect(body).not.toHaveProperty('harness');
  });

  it('Continue with no pick leaves Start disabled with a hint, and its handler starts nothing', async () => {
    const calls: Call[] = [];
    const view = page(calls, []);
    run(() => choice(view, CONTINUE).props.onClick());
    typeInto(view, 'fy-new-ferret-runtime', 'claude-auto');
    typeInto(view, 'fy-new-ferret-folder', '/work/web');
    typeInto(view, 'fy-new-ferret-prompt', 'Go');
    const create = found(view, node => node.type === 'button' && node.children.join('') === 'Start ferret');
    expect(create.props.disabled).toBe(true);
    expect(JSON.stringify(view.toJSON())).toContain('Pick a conversation to continue.');
    await runAsync(async () => create.props.onClick());
    expect(calls.find(call => call.route === 'POST /v1/ferrets')).toBeUndefined();
    // A pick frees it (the pick's harness clears the runtime, so it is typed again).
    run(() => view.root.findByProps({ 'data-row': 'c-77' }).props.onClick());
    typeInto(view, 'fy-new-ferret-runtime', 'codex-main');
    expect(
      found(view, node => node.type === 'button' && node.children.join('') === 'Start ferret').props.disabled,
    ).toBe(false);
  });

  it('Continue → back with no pick keeps the Folder', () => {
    const view = page();
    typeInto(view, 'fy-new-ferret-folder', '/work/typed');
    run(() => choice(view, CONTINUE).props.onClick());
    run(() => choice(view, NEW).props.onClick());
    expect(byId(view, 'fy-new-ferret-folder').props.value).toBe('/work/typed');
  });
});
