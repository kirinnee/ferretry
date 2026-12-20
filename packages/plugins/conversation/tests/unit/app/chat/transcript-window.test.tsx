import { afterEach, expect, test } from 'bun:test';
import { interact, mount, must, type Mounted } from '@ferretry/app/testing';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});
const rows = (): TranscriptEntry[] =>
  Array.from({ length: 640 }, (_, index) => ({
    id: `r${index}`,
    kind: 'user',
    text: `Invented ${index}`,
    offset: index,
    sourceIdentity: '0123456789abcdef',
  }));
const reveal = async (offset: number) => {
  const log = must(view?.container.querySelector('.fy-transcript'), 'the scroller');
  await interact(() => {
    log.dispatchEvent(new CustomEvent('conversation-reveal', { detail: { identity: '0123456789abcdef', offset } }));
  });
};
test('far pieces use placeholders, exact search mounts its piece, and an open card stays mounted', async () => {
  const entries = rows();
  entries[620] = {
    id: 'open-tool',
    kind: 'tool',
    text: 'ran a tool',
    tools: [
      { key: 'call', use: { name: 'Read', input: { path: 'invented.txt' } }, result: { text: 'invented contents' } },
    ],
  };
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={entries} />);
  expect(view.container.querySelectorAll('[data-transcript-kind]').length).toBeLessThan(150);
  const toggle = must(
    view.container.querySelector<HTMLButtonElement>('[data-transcript-kind="tool"] button'),
    'the tool toggle',
  );
  await interact(() => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await reveal(5);
  expect(view.container.textContent).toContain('Invented 5');
  await reveal(300);
  expect(view.container.textContent).toContain('Invented 300');
  expect(toggle.isConnected).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(view.container.querySelectorAll('[data-transcript-kind]').length).toBeLessThan(240);
});
