/**
 * THE BOARD'S DECISION ABOUT A PLAN, DRAWN AS A CARD (Conversation's `conversation.row-body` slot). The panel reads a text ONLY when the chat says
 * the Board wrote it, with its own reader, and draws the card through the frame the chat gives; anything else is handed back as the chat's own
 * words, untouched. Texts are made with the writer's own opening functions, with invented words.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type Mounted, mount } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import {
  SPEC_CHANGES_END,
  SPEC_CHANGES_NO_WORDS,
  specApprovedOpening,
  specChangesOpening,
  specParkedOpening,
  specPlanWords,
} from '../../../contract/index.ts';
import { PressCard } from '../../../app/components/press-card.tsx';
import { PressMessagePanel } from '../../../app/views/press-message-panel.tsx';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const plan = specPlanWords('F7', 2);
const FRAME = (body: unknown) => <article data-framed="">{body as never}</article>;

const draw = async (text: string, extra: Record<string, unknown> = { by: 'board', frame: FRAME }) => {
  const props = { entry: { id: 'row-1', kind: 'user', text }, fallback: <p data-plain>plain words</p>, ...extra };
  view = await mount(<PressMessagePanel {...(props as unknown as PanelProps)} />);
  return view.container;
};
const textOf = (root: ParentNode, find: string): string | undefined =>
  root.querySelector(find)?.textContent ?? undefined;

describe('the Board’s decision about a plan, as a card', () => {
  it('draws a yes as an Approved card in the frame: the task chip and the plan, never the lead’s orders', async () => {
    const root = await draw(`${specApprovedOpening(plan)}: now start the rounds of &F7 and build nothing yourself.`);
    expect(root.querySelector('[data-plain]')).toBeNull();
    expect(root.querySelector('[data-framed] .fy-board-press')).not.toBeNull();
    expect(textOf(root, '.fy-board-press-kind')).toBe('Approved');
    expect(textOf(root, '.fy-board-press-chip')).toContain('F7');
    expect(textOf(root, '.fy-board-press-about')).toBe('The plan, version 2');
    expect(root.textContent).not.toContain('build nothing yourself');
  });

  it('says "with no loop" for a yes that asked for none', async () => {
    const root = await draw(`${specApprovedOpening(plan, true)}: now build it yourself.`);
    expect(textOf(root, '.fy-board-press-about')).toBe('The plan, version 2, with no loop');
  });

  it('draws a wish for changes with the owner’s own words, and with none, no words line', async () => {
    const root = await draw(`${specChangesOpening(plan)}: Smaller, and only the porch.${SPEC_CHANGES_END}`);
    expect(textOf(root, '.fy-board-press-kind')).toBe('Wants changes');
    expect(textOf(root, '.fy-board-press-words')).toBe('Smaller, and only the porch.');
    await view?.unmount();
    const none = await draw(`${specChangesOpening(plan)}${SPEC_CHANGES_NO_WORDS}: ask the owner what to change.`);
    expect(none.querySelector('.fy-board-press-words')).toBeNull();
  });

  it('draws "Not now" as Parked', async () => {
    const root = await draw(`${specParkedOpening('F9')}: do not go on with it.`);
    expect(textOf(root, '.fy-board-press-kind')).toBe('Parked');
    expect(textOf(root, '.fy-board-press-about')).toBe('Not now');
  });

  it('keeps the sent text one tap away, and copyable', async () => {
    const text = `${specParkedOpening('F9')}: do not go on with it.`;
    const root = await draw(text);
    expect(root.querySelector('.fy-board-press-raw')).toBeNull();
    (root.querySelector('.fy-board-press-raw-toggle') as HTMLElement).click();
    await Promise.resolve();
    expect(textOf(root, '.fy-board-press-raw')).toBe(text);
  });

  it('hands every other text back as the chat’s words: the owner’s own message, a text with no frame, another Board line', async () => {
    const text = `${specApprovedOpening(plan)}: go on with it.`;
    expect((await draw(text, {})).querySelector('[data-plain]')).not.toBeNull();
    await view?.unmount();
    expect((await draw(text, { by: 'board' })).querySelector('[data-plain]')).not.toBeNull();
    await view?.unmount();
    const other = await draw('The owner asked you to take over task &F7.');
    expect(other.querySelector('[data-plain]')).not.toBeNull();
    expect(other.querySelector('[data-framed]')).toBeNull();
  });

  it('draws nothing at all when there are no plain words to give back', async () => {
    view = await mount(
      <PressMessagePanel
        {...({ entry: { id: 'r', kind: 'user', text: 'x' }, by: 'board' } as unknown as PanelProps)}
      />,
    );
    expect(view.container.textContent).toBe('');
  });

  it('the card alone: a press the way PressCard is given it', async () => {
    view = await mount(<PressCard press={{ kind: 'parked', task: 'F2' }} text="sent" />);
    expect(textOf(view.container, '.fy-board-press-kind')).toBe('Parked');
  });
});
