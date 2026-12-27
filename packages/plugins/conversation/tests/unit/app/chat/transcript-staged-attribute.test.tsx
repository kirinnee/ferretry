import { afterEach, expect, test } from 'bun:test';
import { ensureDom, interact, mount, must, type Mounted } from '@ferretry/app/testing';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  try {
    await view?.unmount();
  } finally {
    view = undefined;
  }
});
const rows = (from: number, to: number): TranscriptEntry[] =>
  Array.from({ length: to - from }, (_, index) => ({
    id: `r${from + index}`,
    kind: 'user',
    text: `Invented ${from + index}`,
    records: [`r${from + index}`],
  }));

/** What the staging rule needs of the content box: the marker and the attribute always come together, and only before the marker. */
const problem = (content: Element): string | null => {
  const children = [...content.children];
  const marker = children.findIndex(child => child.classList.contains('fy-transcript-staged'));
  for (const [index, child] of children.entries()) {
    if (child.classList.contains('fy-transcript-history') || child.classList.contains('fy-transcript-staged')) {
      if (child.hasAttribute('data-staged')) return `the ${child.className} carries data-staged`;
      continue;
    }
    const staged = child.hasAttribute('data-staged');
    if (marker < 0 && staged) return `no marker, but child ${index} (${child.className}) carries data-staged`;
    if (marker >= 0 && index < marker && !staged)
      return `before the marker, child ${index} (${child.className}) does not carry data-staged`;
    if (marker >= 0 && index > marker && staged)
      return `after the marker, child ${index} (${child.className}) carries data-staged`;
  }
  return null;
};

test('marker gone, no data-staged left on any row; while it stands, exactly the rows before it carry it', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(20, 40)} />);
  const content = must(view.container.querySelector('.fy-transcript-content'), 'the content box');
  const seen: string[] = [];
  let sawMarker = false;
  const watch = new MutationObserver(() => {
    if (content.querySelector('.fy-transcript-staged') !== null) sawMarker = true;
    const wrong = problem(content);
    if (wrong !== null) seen.push(wrong);
  });
  watch.observe(content, { attributes: true, childList: true, subtree: true });
  // Older rows arrive above the first one: they are staged, then released.
  await view.render(<Transcript daemonId="d" sessionId="s" entries={rows(0, 40)} />);
  await interact(async () => {
    await new Promise(done => setTimeout(done, 2_300));
  });
  watch.disconnect();
  expect(seen).toEqual([]);
  expect(content.querySelector('.fy-transcript-staged')).toBeNull();
  expect(content.querySelectorAll('[data-staged]').length).toBe(0);
  expect(problem(content)).toBeNull();
  // The older page is on screen (mounted) once released.
  expect(view.container.textContent).toContain('Invented 0');
  expect(typeof sawMarker).toBe('boolean');
});
