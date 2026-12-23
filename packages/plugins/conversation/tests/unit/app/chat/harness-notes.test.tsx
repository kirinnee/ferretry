import { afterEach, expect, test } from 'bun:test';
import { interact, mount, must, type Mounted } from '@ferretry/app/testing';
import { JsonValueSchema } from '@ferretry/std';
import { ConversationHistory } from '../../../../app/chat/conversation-history.ts';
import { ChatLogRowSchema, conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { harnessNote } from '../../../../app/chat/harness-note.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { ConversationBodyContext } from '../../../../app/chat/conversation-rest.tsx';

const hidden = 'Invented private instructions belong behind the disclosure.';
const cases = [
  {
    name: 'skill load',
    text: `Base directory for this skill: /invented/skills/quiet-reader\n${hidden}`,
    label: 'Loaded skill quiet-reader',
  },
  { name: 'system reminder', text: `<system-reminder>\n${hidden}\n</system-reminder>`, label: 'System reminder' },
  { name: 'command expansion', text: `<command-name>/review</command-name>\n${hidden}`, label: 'Command' },
  {
    name: 'compact summary',
    text: `This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n${hidden}`,
    label: 'Context compacted',
  },
  { name: 'unknown harness note', text: hidden, label: 'Harness note' },
  {
    name: 'skill command-name fallback',
    text: `Base directory for this skill:\n<command-name>/quiet-reader</command-name>\n${hidden}`,
    label: 'Loaded skill quiet-reader',
  },
];
const views: Mounted[] = [];
test('a one-line note of the runner is its own label; a longer or unknown one stays behind the disclosure', () => {
  for (const line of [
    'Asked to allow: bash: ls',
    'Chose “Reject” for: bash: rm x',
    'Context compacted (auto): 9 tokens before, 4 tokens after',
  ])
    expect(harnessNote(line).label).toBe(line);
  expect(harnessNote(`Asked to allow: ls\n${hidden}`).label).toBe('Harness note');
});
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});
test('a clipped harness note asks for its remaining body only after it is opened', async () => {
  const prior = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(readonly notify: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.notify(
        [{ target, isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  try {
    const reads: string[] = [];
    const row = ChatLogRowSchema.parse({
      id: 'cut-note',
      version: { epoch: 1, seq: 1 },
      kind: 'note',
      by: 'harness',
      text: hidden,
      clipped: true,
    });
    const view = await mount(
      <ConversationBodyContext.Provider
        value={{
          states: new Map(),
          load: async id => {
            reads.push(id);
          },
        }}
      >
        <Transcript daemonId="d" sessionId="s" entries={conversationEntries([row])} />
      </ConversationBodyContext.Provider>,
    );
    views.push(view);
    expect(reads).toEqual([]);
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('.fy-message-harness button'), 'the collapsed note').click(),
    );
    expect(reads).toEqual(['cut-note']);
  } finally {
    globalThis.IntersectionObserver = prior;
  }
});
for (const route of ['live', 'scroll-back'] as const)
  for (const example of cases) {
    test(`${example.name} is one collapsed line on ${route}, with the entire body only after a click`, async () => {
      const row = ChatLogRowSchema.parse({
        id: 'invented:note',
        version: { epoch: 1, seq: 1 },
        kind: 'note',
        by: 'harness',
        text: example.text,
      });
      const history = new ConversationHistory({
        page: async () => ({ rows: [row], next: null, below: 'start', head: { epoch: 1, seq: 1 } }),
      });
      if (route === 'live')
        history.accept({
          id: 'conversation:invented',
          generation: 0,
          status: 'live',
          value: JsonValueSchema.parse([row]),
          version: { epoch: 1, seq: 1 },
          more: false,
          asOf: 0,
          gaps: [],
        });
      else await history.loadOlder();
      const view = await mount(
        <Transcript daemonId="d" sessionId="invented" entries={conversationEntries(history.get().rows)} />,
      );
      views.push(view);
      const toggles = view.container.querySelectorAll<HTMLButtonElement>('.fy-message-harness button');
      expect(toggles.length).toBe(1);
      const toggle = must(toggles[0], 'the one collapsed harness note');
      expect(toggle.textContent).toBe(example.label);
      expect(view.container.textContent).not.toContain(hidden);
      await interact(() => toggle.click());
      expect(view.container.textContent).toContain(hidden);
      expect(view.container.textContent).toContain(example.text);
      await interact(() => toggle.click());
      expect(view.container.textContent).not.toContain(hidden);
    });
  }
