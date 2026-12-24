import { afterEach, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { fakeClient, flush } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const row = (extra: Record<string, unknown> = {}) => ({
  task: 'F12',
  generation: 1,
  title: 'Sort the pine ledger',
  folder: '/work/pine',
  state: 'held',
  sentence: 'Used $1.12. The spec allows $1.00.',
  usedUsd: 1.12,
  limitUsd: 1,
  stoppedAt: 1798107000000,
  hold: { ask: 'loops.trip:F12:g1:1' },
  continuation: { kind: 'hold', ask: 'loops.trip:F12:g1:1' },
  money: {
    task: 'F12',
    generation: 1,
    version: 2,
    amountUsd: 2,
    leftUsd: 0.88,
    settingUsd: 3,
    allowAvailable: true,
    sentence: 'The new spec is approved.',
  },
  members: [],
  ...extra,
});
async function draw(value = row()) {
  const { client } = fakeClient({
    'GET /v1/rounds/money-stops/:key': () => ({
      key: 'invented',
      scope: 'run',
      sentence: value.sentence,
      resetsAtMs: 0,
      timeZone: 'America/Los_Angeles',
      runs: [value],
    }),
  });
  const Card = loopsAskRenderer(client);
  mounted = await mount(<Card value={{ raiseKey: 'loops.money:invented' }} />);
  await flush();
  return mounted.container;
}

test('L2/L4/W3: the filled primary shows remaining money before a closed optional note', async () => {
  const root = await draw();
  const button = root.querySelector('[data-money-go]');
  expect(button?.getAttribute('data-variant')).toBe('primary');
  expect(button?.textContent).toBe('Go on with up to $0.88 more');
  const note = root.querySelector('[data-money-note]') as HTMLDetailsElement;
  expect(note).not.toBeNull();
  expect(note.open).toBe(false);
  expect(button!.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  expect(root.textContent).not.toContain('The money stop');
});

test('W10: a direct start offers no message field that would lose the words', async () => {
  const root = await draw(
    row({
      hold: undefined,
      continuation: {
        kind: 'start',
        request: {
          lead: 'invented-lead',
          folder: '/work/pine',
          runtimes: { builder: 'claude-default', reviewers: ['other'] },
        },
      },
    }),
  );
  expect(root.querySelector('textarea')).toBeNull();
});

test('W1/L2: a spec stop has short numbered instructions and New spec is the only filled action', async () => {
  const current = row();
  const root = await draw(
    row({
      recovery: 'spec',
      money: { ...current.money, allowAvailable: false, refusal: { kind: 'needs-yes', scope: 'run' } },
    }),
  );
  expect(root.querySelectorAll('ol li')).toHaveLength(3);
  expect(root.textContent).toContain('Come back here and press Go on.');
  expect(root.querySelector('[data-money-choice="new-spec"]')?.getAttribute('data-variant')).toBe('primary');
  expect(root.querySelectorAll('button[data-variant="primary"]')).toHaveLength(1);
});

test('W2: a readable ready stop offers no Check again action', async () => {
  const root = await draw();
  expect(root.querySelector('[data-money-reload]')).toBeNull();
});
