/**
 * A LETTER IS DRAWN BY THE SAME READER AS AN ANSWER. A message another ferret sent, one this ferret sent, and a long one that came through a
 * file are Durian Markdown: their parts are drawn, never shown as the code they are written with. The shell's plain Markdown drew them before.
 */
import { describe, expect, it } from 'bun:test';
import {
  type ReferenceMedia,
  type ReferenceMediaFile,
  ReferenceSurfaceProvider,
  ScreenHrefProvider,
} from '@ferretry/app';
import { ensureDom, interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { type HandoffDocument, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import type { ReactNode } from 'react';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { QueueProse } from '../../../../app/queue/queue-prose.tsx';
import { testHref } from '../../../support/app/client.tsx';
import { untilDrawn, withDurianReader } from '../../../support/durian-reader.tsx';
import { NEAR_SCREEN } from '../hypermedia/near-screen.ts';

ensureDom();
const FENCE = '`'.repeat(3);
const LETTER = [
  'The beds are **wet**.',
  [`${FENCE}terminal`, '$ water roses', 'done', FENCE].join('\n'),
  [`${FENCE}filetree`, 'shed/', '  hose.ts', FENCE].join('\n'),
].join('\n\n');
const AT = Date.UTC(2026, 9, 18, 2, 45, 0);

const RECEIVED: TranscriptEntry = {
  id: 'p1',
  kind: 'user',
  text: LETTER,
  at: AT,
  peer: { name: 'torrey', kind: 'message' },
} as TranscriptEntry;

const SENT: TranscriptEntry = {
  id: 'sent:k1',
  kind: 'tool',
  text: 'sent to tanna',
  at: AT,
  tools: [{ key: 'k1', use: { name: 'Bash', input: { command: 'fy send tanna' } }, result: { text: 'delivered' } }],
  sent: { to: 'tanna', body: LETTER, ask: false, state: 'delivered' },
} as TranscriptEntry;

const PATH = '/home/me/.ferretry/state/sessions/s1/turns/turn-008.md';
const BY_FILE: TranscriptEntry = {
  id: 'u1',
  kind: 'user',
  text: turnFileInstruction(PATH),
  label: 'You',
  at: AT,
  handoff: { kind: 'turn', name: 'turn-008', turn: 8, path: PATH },
} as TranscriptEntry;

const FILE: HandoffDocument = { name: 'turn-008', message: LETTER, attachments: [] };
const source: HandoffSource = { daemon: daemonConnection('letters'), sessionId: 's1', read: async () => FILE };

const drawn = async (row: ReactNode): Promise<{ readonly box: HTMLElement; readonly end: () => Promise<void> }> => {
  const view = await mount(withDurianReader(<HandoffSourceProvider source={source}>{row}</HandoffSourceProvider>));
  await untilDrawn(view.container, '.dh-doc');
  return { box: view.container, end: () => view.unmount() };
};

describe('a letter in the chat', () => {
  for (const [name, entry, words] of [
    ['another ferret sent', RECEIVED, '.fy-peer-body'],
    ['this ferret sent', SENT, '.fy-sent-body'],
    ['that came through a file', BY_FILE, '.fy-handoff-text'],
  ] as const)
    it(`${name} is drawn with its parts`, async () => {
      const { box, end } = await drawn(<TranscriptRow entry={entry} />);
      await untilDrawn(box, '.dh-doc .term');
      const letter = must(box.querySelector<HTMLElement>(words), 'the words');
      expect(letter.querySelectorAll('.dh-doc .term')).toHaveLength(1);
      expect(letter.querySelectorAll('.dh-doc .ft, .dh-doc .filetree, .dh-doc [role="tree"]').length).toBeGreaterThan(
        0,
      );
      expect(letter.querySelector('strong')?.textContent).toBe('wet');
      expect(letter.textContent).not.toContain(FENCE);
      await end();
    });

  it('a part that runs stands there as code in the answers a person gave, with nothing to press, and as a part in a ferret’s letter', async () => {
    const text = [`${FENCE}interactive title="Rain"`, '@html', '<input type="range">', FENCE].join('\n');
    const given: HandoffSource = { ...source, read: async () => ({ ...FILE, message: text }) };
    const own = await mount(
      withDurianReader(
        <HandoffSourceProvider source={given}>
          <TranscriptRow entry={BY_FILE} />
        </HandoffSourceProvider>,
      ),
    );
    await untilDrawn(own.container, '.dh-doc');
    expect(own.container.textContent).toContain('@html');
    expect(own.container.querySelector('iframe, [data-fy-interactive]')).toBeNull();
    await own.unmount();
    const letter = await drawn(<TranscriptRow entry={{ ...RECEIVED, text }} />);
    await untilDrawn(letter.box, '.fy-interactive');
    expect(letter.box.querySelector('[data-fy-interactive="asks"]')).toBeNull();
    await letter.end();
  });

  for (const [name, entry, words] of [
    ['received', RECEIVED, '.fy-peer-text'],
    ['sent', SENT, '.fy-sent-text'],
  ] as const)
    it(`${name}: a press on something in it that answers for itself leaves the open letter open`, async () => {
      const text = ['**One.**', '', ':::accordion', '#### Why', 'Because.', ':::'].join('\n');
      const row = entry.sent === undefined ? { ...entry, text } : { ...entry, sent: { ...entry.sent, body: text } };
      const { box, end } = await drawn(<TranscriptRow entry={row as TranscriptEntry} />);
      await untilDrawn(box, '.dh-doc summary');
      const letter = must(box.querySelector<HTMLElement>(words), 'the letter');
      const open = (): boolean => letter.hasAttribute('data-open');
      const press = (on: Element | null) => interact(() => must(on as HTMLElement, 'what is pressed').click());
      await press(letter.querySelector('strong'));
      expect(open()).toBe(true);
      await press(letter.querySelector('summary'));
      expect(open()).toBe(true);
      expect(letter.querySelector('details')?.open).toBe(true);
      await press(letter.querySelector('details p'));
      expect(open()).toBe(true);
      await press(letter.querySelector('strong'));
      expect(open()).toBe(false);
      await end();
    });

  it('a picture by an address of the web stays the words it is', async () => {
    const { box, end } = await drawn(
      <TranscriptRow entry={{ ...RECEIVED, text: '![The bed](https://example.com/bed.png)' }} />,
    );
    expect(must(box.querySelector('.fy-peer-body .dh-doc'), 'the letter').textContent).toContain('The bed');
    expect(box.querySelector('.fy-peer-body img')).toBeNull();
    await end();
  });
});

/** Two ferrets of one repository have the same path in two folders: the file a letter shows is the writer's. */
describe('whose file a letter shows', () => {
  const PICTURE = '![After the rain](@out/after.png)';
  /** What each ferret's folder was asked for, by its id; `own` is the ferret whose chat it is. */
  const folders = () => {
    const asked: [string, ReferenceMediaFile][] = [];
    const of = (ferret: string): ReferenceMedia => ({
      read: async file => {
        asked.push([ferret, file]);
        return { bytes: new Uint8Array([1, 2, 3]) };
      },
    });
    const held = new Map<string, ReferenceMedia>();
    const mediaOf = (ferret: string): ReferenceMedia => {
      const known = held.get(ferret) ?? of(ferret);
      held.set(ferret, known);
      return known;
    };
    return { asked, surface: { media: of('own'), mediaOf } };
  };
  const show = async (row: ReactNode) => {
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class extends NEAR_SCREEN {
      readonly #saw: IntersectionObserverCallback;
      constructor(saw: IntersectionObserverCallback) {
        super(saw);
        this.#saw = saw;
      }
      override observe(): void {
        this.#saw([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
      }
    } as unknown as typeof IntersectionObserver;
    const { asked, surface } = folders();
    const { box, end } = await drawn(<ReferenceSurfaceProvider surface={surface}>{row}</ReferenceSurfaceProvider>);
    await settleUntil(
      () => asked.length > 0 || box.querySelector('.dh-img-off[title]') !== null,
      'the picture, or why not',
      interact,
    );
    const why = box.querySelector('.dh-img-off')?.getAttribute('title') ?? null;
    await end();
    globalThis.IntersectionObserver = real;
    return { asked: asked.map(([ferret]) => ferret), why };
  };
  const NOBODY = { asked: [], why: "this page cannot read a ferret's files" };

  for (const [name, row, whose] of [
    [
      'one it received: the sender’s',
      { ...RECEIVED, text: PICTURE, peer: { name: 'torrey', sessionId: 'f-torrey', kind: 'message' } },
      'f-torrey',
    ],
    ['one it sent: its own', { ...SENT, sent: { ...SENT.sent, body: PICTURE } }, 'own'],
  ] as const)
    it(name, async () => {
      expect(await show(<TranscriptRow entry={row as TranscriptEntry} />)).toEqual({ asked: [whose], why: null });
    });

  it('one whose sender has no id, and the program’s own line: nobody’s, and the reason stands there', async () => {
    expect(await show(<TranscriptRow entry={{ ...RECEIVED, text: PICTURE }} />)).toEqual(NOBODY);
    expect(await show(<TranscriptRow entry={{ id: 'n', kind: 'system', text: PICTURE } as TranscriptEntry} />)).toEqual(
      NOBODY,
    );
  });

  it('one that waits in the queue: the sender’s', async () => {
    expect(await show(<QueueProse from="f-torrey" own={false} text={PICTURE} />)).toEqual({
      asked: ['f-torrey'],
      why: null,
    });
    expect(await show(<QueueProse from={undefined} own={false} text={PICTURE} />)).toEqual(NOBODY);
  });
});

it('a line of the program’s is drawn by the same reader, and leads to the ferret it names', async () => {
  const navigated: string[] = [];
  const surface = {
    agentReferenceResolver: () => ({ daemonId: 'd1', sessionId: 'f-torrey', name: 'torrey' }),
    onNavigate: (to: string) => void navigated.push(to),
  };
  const text = 'Your message to :torrey did not reach it: `fy send torrey …`.';
  const { box, end } = await drawn(
    <ScreenHrefProvider href={testHref}>
      <ReferenceSurfaceProvider surface={surface as never}>
        <TranscriptRow entry={{ id: 'n', kind: 'system', text } as TranscriptEntry} />
      </ReferenceSurfaceProvider>
    </ScreenHrefProvider>,
  );
  await untilDrawn(box, '.fy-system-text a');
  expect(box.querySelector('.fy-system-text code')?.textContent).toBe('fy send torrey …');
  await interact(() => box.querySelector<HTMLElement>('.fy-system-text a')?.click());
  expect(navigated).toHaveLength(1);
  expect(navigated[0]).toContain('f-torrey');
  await end();
});
