import { afterEach, describe, expect, test } from 'bun:test';
import type { ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import { createPanel } from '../../../app/views/pack-call-panel.tsx';
import { type Mounted, mount } from '../support/dom.ts';
import { ferretSummary, printedNew, printedWait } from '../support/printed-new.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const scripted = () => {
  const calls: string[] = [];
  return {
    calls,
    client: {
      call: async (key: string) => {
        calls.push(key);
        throw new Error('offline');
      },
    } as never,
  };
};

// What the real `fy new` printed for it, never a sentence typed from memory.
const STARTED = (await printedNew({ ferret: ferretSummary({ id: 'mvnadia-1' }) }, ['go'])).stdout;

const entry = (command: string, text = ''): ConversationRowEntry => ({
  id: 'tools:k1',
  kind: 'tool',
  text: 'ran a tool',
  tools: [{ key: 'k1', name: 'Bash', command, result: { text } }],
});

describe('the Pack card as a conversation.row panel', () => {
  test('a row with a Pack start draws its card, reading the lead’s pack table once', async () => {
    const api = scripted();
    const Panel = createPanel(api.client);
    view = await mount(<Panel entry={entry('fy new --runtime claude-auto-work "go"', STARTED)} subject="lead" />);
    const task = view.container.querySelector('.fy-message-pack');
    expect(task?.getAttribute('data-pack-kind')).toBe('start');
    expect(task?.getAttribute('data-transcript-density')).toBe('message');
    expect(task?.textContent).toContain('Started helper');
    expect(api.calls).toEqual(['GET /v1/ferrets/:ferretId/pack']);
  });

  test('a row with no Pack command draws nothing and asks the machine nothing', async () => {
    const api = scripted();
    const Panel = createPanel(api.client);
    view = await mount(<Panel entry={entry('ls -la')} subject="lead" />);
    expect(view.container.querySelector('.fy-message-pack')).toBeNull();
    expect(api.calls).toEqual([]);
  });

  test('without a ferret or a row it draws nothing', async () => {
    const Panel = createPanel(scripted().client);
    view = await mount(<Panel subject="lead" />);
    expect(view.container.innerHTML).toBe('');
  });
});

test('a mounted Pack wait requests its clipped 3.2 KiB result and then shows the whole outcome', async () => {
  const Panel = createPanel(scripted().client);
  // What the real `fy wait --json` printed for a long result, never a line typed from memory.
  const finished = ferretSummary({ id: 'helper', state: 'stopped', finishedAt: '2026-10-20T00:00:03.000Z' });
  const words = 'Invented outcome '.repeat(200) + 'END OF RESULT';
  const whole = (
    await printedWait(
      { ferret: finished, result: { id: finished.id, state: 'stopped', finished: true, summary: words } },
      true,
    )
  ).stdout;
  let reads = 0;
  const offered = {
    ...entry('fy wait --json helper'),
    tools: [
      {
        key: 'k1',
        name: 'Bash',
        command: 'fy wait --json helper',
        result: { text: whole.slice(0, 2048), omitted: whole.length - 2048 },
        loadResult: async () => {
          reads++;
        },
      },
    ],
  };
  view = await mount(<Panel entry={offered} subject="lead" />);
  expect(reads).toBe(1);
  await view.render(<Panel entry={entry('fy wait --json helper', whole)} subject="lead" />);
  expect(view.container.textContent).toContain('END OF RESULT');
});
