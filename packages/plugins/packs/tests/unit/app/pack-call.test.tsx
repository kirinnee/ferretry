import { afterEach, describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import type { ReactNode } from 'react';
import type { PackRow } from '../../../contract/index.ts';
import type { PackCall, PackStartCall, PackStartOutcome } from '../../../app/lib/pack-calls.ts';
import type { TranscriptEntry } from '../../../app/lib/shell-ports.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { mockUi } from '../support/ui-doubles.tsx';

// The seam's parts (`app/ui.ts`) stand in as the smallest honest doubles: a Markdown that reads bold, a proved name
// that links to its ferret, a footer, and a tool group that shows the command.
mockUi({
  Markdown: ({ text, className }: { text: string; className?: string }): ReactNode => (
    <div className={className}>
      {text
        .split(/(\*\*[^*]+\*\*)/u)
        .map(part => (part.startsWith('**') ? <strong key={part}>{part.slice(2, -2)}</strong> : part))}
    </div>
  ),
  PeerName: ({ peer }: { peer: { name: string; ferretId: string } }): ReactNode => (
    <a className="fy-peer-name" href={`/ferret/${peer.ferretId}`}>
      {peer.name}
    </a>
  ),
  MessageFooter: (): ReactNode => <span className="fy-message-footer" />,
  ToolGroup: ({ calls }: { calls: readonly { use: { name?: string } }[] }): ReactNode => (
    <pre>{calls[0]?.use.name}</pre>
  ),
  useReferenceSurface: () => ({}),
  WrittenBy: ({ ferret, children }: { ferret: string | undefined; children: ReactNode }): ReactNode => (
    <div data-written-by={ferret}>{children}</div>
  ),
  cn: (...parts: unknown[]) => parts.filter(Boolean).join(' '),
});
// The task is loaded after the seam is mocked.
const task = async () => await import('../../../app/components/pack-call.tsx');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const row = (pack: PackCall): TranscriptEntry => ({
  id: 'pack:k1',
  kind: 'tool',
  text: 'started a helper',
  at: Date.UTC(2026, 9, 20, 2, 0, 0),
  tools: [{ key: 'k1', use: { name: 'Bash', input: { command: 'fy new --auto "Review it"' } }, result: { text: '' } }],
  pack,
});

const started = (overrides: Partial<Extract<PackStartOutcome, { outcome: 'started' }>> = {}): PackStartOutcome => ({
  outcome: 'started',
  id: 'mvnadia-1',
  name: 'nadia',
  runtime: 'claude-auto-work',
  model: 'claude-opus-5-5',
  decidedBy: 'you',
  attempts: [{ runtime: 'claude-auto-work', model: 'claude-opus-5-5', outcome: 'started', probe: 812 }],
  ...overrides,
});

const start = (overrides: Partial<PackStartCall> = {}): PackStartCall => ({
  kind: 'new',
  runtime: 'claude-auto-work',
  model: 'claude-opus-5-5',
  effort: 'high',
  auto: false,
  brief: 'Review the pack service for races.\n\nReport **findings**.',
  progress: { state: 'done', value: started() },
  ...overrides,
});

const child: PackRow = {
  id: 'mvnadia-1',
  name: 'nadia',
  parent: 'lead',
  depth: 1,
  model: 'claude-opus-5-5',
  state: 'needs-you',
  ferretState: 'working',
  last: { at: InstantSchema.parse('2026-10-20T02:00:00.000Z'), source: 'note', text: 'Trust this folder?' },
};

const show = async (pack: PackCall, rows?: readonly PackRow[]) => {
  const { PackCallRow, PackRowsProvider } = await task();
  view = await mount(
    <PackRowsProvider rows={rows}>
      <PackCallRow entry={row(pack)} pack={pack} rhythm={{ 'data-transcript-density': 'message' }} />
    </PackRowsProvider>,
  );
  return must(view.container.querySelector<HTMLElement>('.fy-message-pack'), 'the card');
};

const lines = (task: HTMLElement): string[] =>
  [...task.querySelectorAll('.fy-pack-line')].map(line => line.textContent ?? '');

describe('a helper start in the lead’s chat', () => {
  test('is a "Started helper" card: the proved name, what it runs on, the probe, its live state and brief', async () => {
    const task = await show(start(), [child]);
    expect(task.dataset.packKind).toBe('start');
    expect(task.dataset.packState).toBe('started');
    expect(task.dataset.transcriptDensity).toBe('message');
    expect(task.querySelector('header')?.textContent).toContain('Started helper');
    expect(must(task.querySelector('header a'), 'the link').getAttribute('href')).toBe('/ferret/mvnadia-1');
    expect(lines(task)).toEqual([
      'claude-auto-work · claude-opus-5-5 · effort high',
      'decided by you · answered the probe in 812 ms',
      'Needs you — Trust this folder?',
    ]);
    // The brief is folded to its first line and opens to the whole, as Markdown.
    const brief = must(task.querySelector<HTMLDetailsElement>('.fy-pack-fold'), 'the brief');
    expect(brief.open).toBe(false);
    expect(brief.querySelector('.fy-pack-fold-preview')?.textContent).toBe('Review the pack service for races.');
    expect(brief.querySelector('.fy-pack-fold-body strong')?.textContent).toBe('findings');
    // No result yet, and the command is one tap away.
    expect(task.querySelector('[data-pack-collected]')).toBeNull();
    const toggle = must(task.querySelector<HTMLButtonElement>('.fy-sent-command-toggle'), 'the toggle');
    await interact(() => toggle.click());
    expect(toggle.textContent).toBe('Hide command');
    expect(task.textContent).toContain('Bash');
  });

  test('lists every candidate tried, a Jev note and a cached probe; says nothing live it cannot see', async () => {
    const task = await show(
      start({
        effort: undefined,
        progress: {
          state: 'done',
          value: started({
            decidedBy: 'jev',
            note: 'Jev could not answer, so the routing prompt decided.',
            model: undefined,
            effort: 'max',
            attempts: [
              {
                runtime: 'codex-w',
                model: 'gpt-6-astra',
                outcome: 'refused',
                probe: 0,
                code: 'out_of_quota',
                message: 'used up',
              },
              { runtime: 'claude-w', outcome: 'refused', code: 'cli_missing', message: '' },
              { runtime: 'claude-auto-work', outcome: 'started', probe: 'cached' },
            ],
          }),
        },
      }),
      [],
    );
    expect(lines(task)).toEqual([
      'claude-auto-work · claude-opus-5-5 · effort max',
      'decided by jev · probe cached',
      'Jev could not answer, so the routing prompt decided.',
    ]);
    const tried = must(task.querySelectorAll<HTMLDetailsElement>('.fy-pack-fold')[0], 'the attempts');
    expect(tried.querySelector('.fy-pack-fold-label')?.textContent).toBe('Tried 3 candidates');
    expect([...tried.querySelectorAll('li')].map(item => item.textContent)).toEqual([
      'refused codex-w · gpt-6-astra (probe 0 ms) — out_of_quota: used up',
      'refused claude-w — cli_missing',
      'started claude-auto-work (probe cached)',
    ]);
    // Not in the pack table read: no live line.
    expect(task.querySelector('[data-pack-live]')).toBeNull();
    expect(task.querySelector('header .fy-peer-name')?.textContent).toBe('nadia');
  });

  test('renders who decided in the words it was given, a multi-word decider included', async () => {
    const task = await show(
      start({ progress: { state: 'done', value: started({ decidedBy: 'the routing prompt', attempts: [] }) } }),
    );
    expect(lines(task)).toContain('decided by the routing prompt');
  });

  test('a start with no probe on record says only who decided', async () => {
    const task = await show(start({ progress: { state: 'done', value: started({ attempts: [] }) } }));
    expect(lines(task)).toContain('decided by you');
  });

  test('a start nobody said who decided names no decider, and falls back to the command for the runtime', async () => {
    const printed: PackStartOutcome = {
      outcome: 'started',
      id: 'mvnadia-1',
      name: 'nadia',
      model: 'claude-opus-5-5',
      attempts: [],
    };
    const task = await show(start({ progress: { state: 'done', value: printed } }));
    expect(lines(task).join(' ')).not.toContain('decided by');
    expect(lines(task)).toContain('claude-auto-work · claude-opus-5-5 · effort high');
  });

  test('folds a collected result INTO the card, in every state a wait can be in', async () => {
    const cases: Array<[PackStartCall['collected'], string, string[]]> = [
      [{ state: 'running' }, 'Waiting for its result…', []],
      [
        { state: 'done', value: { status: 'completed', summary: 'Found **two** races.', stopped: true, note: 'n' } },
        'Result collected',
        ['Ended completed · stopped once its result was collected', 'n'],
      ],
      [
        { state: 'done', value: { status: 'awaiting_user', stopped: false } },
        'Result collected',
        ['Ended awaiting user', 'It reported no result.'],
      ],
      [{ state: 'failed', reason: 'the daemon went away' }, 'Could not collect its result', ['the daemon went away']],
      [{ state: 'unread' }, 'Result collected — not recognised; see the command', []],
    ];
    for (const [collected, title, said] of cases) {
      const task = await show(start({ collected }));
      const result = must(task.querySelector<HTMLElement>('[data-pack-collected]'), 'the result');
      expect(result.querySelector('.fy-pack-section-title')?.textContent).toBe(title);
      expect([...result.querySelectorAll('.fy-pack-line')].map(line => line.textContent)).toEqual(said);
      if (collected?.state === 'done' && collected.value.summary !== undefined)
        expect(result.querySelector('.fy-pack-result-body strong')?.textContent).toBe('two');
      await view?.unmount();
      view = null;
    }
  });

  test('says starting, failed and not recognised without claiming a ferret', async () => {
    let task = await show(start({ progress: { state: 'running' } }));
    expect(task.querySelector('header')?.textContent).toBe('Starting a helper…');
    expect(lines(task)).toEqual(['claude-auto-work · claude-opus-5-5 · effort high']);
    await view?.unmount();

    task = await show(
      start({
        auto: true,
        runtime: undefined,
        model: undefined,
        effort: undefined,
        progress: { state: 'failed', reason: 'the daemon is not running' },
      }),
    );
    expect(task.dataset.packState).toBe('failed');
    expect(task.querySelector('header')?.textContent).toBe('Could not start a helper');
    expect(must(task.querySelector('[role="alert"]'), 'the alert').textContent).toBe('the daemon is not running');
    expect(lines(task)[0]).toBe('chosen by Ferretry');
    await view?.unmount();

    task = await show(
      start({ runtime: undefined, model: undefined, effort: undefined, progress: { state: 'unread' } }),
    );
    expect(task.querySelector('header')?.textContent).toBe('Helper start');
    expect(lines(task)).toEqual(['Its answer was not recognised — see the command.']);
  });

  test('a brief it could not see says where it came from; an empty one says nothing', async () => {
    let task = await show(start({ brief: null, briefFile: '/tmp/brief.md' }));
    expect(lines(task)).toContain('The brief was read from /tmp/brief.md.');
    await view?.unmount();
    task = await show(start({ brief: null }));
    expect(lines(task)).toContain('The brief was composed by a shell command.');
    await view?.unmount();
    task = await show(start({ brief: '' }));
    expect(task.querySelector('.fy-pack-fold')).toBeNull();
  });
});

describe('a refused start', () => {
  test('names the code and message out loud, the remedy, every attempt, and that it tried again', async () => {
    const task = await show(
      start({
        retried: true,
        progress: {
          state: 'done',
          value: {
            outcome: 'refused',
            code: 'probe_failed',
            message: 'codex-auto-work did not answer a "reply OK" check.',
            remedy: 'Try the next candidate.',
            attempts: [
              {
                runtime: 'codex-auto-work',
                model: 'gpt-6-astra',
                outcome: 'refused',
                probe: 45000,
                code: 'probe_failed',
                message: 'timed out',
              },
            ],
          },
        },
      }),
    );
    expect(task.dataset.packState).toBe('refused');
    expect(task.querySelector('header')?.textContent).toBe('Helper not startedprobe_failed');
    expect(must(task.querySelector('[role="alert"]'), 'the alert').textContent).toBe(
      'codex-auto-work did not answer a "reply OK" check.',
    );
    expect(lines(task)).toEqual([
      'claude-auto-work · claude-opus-5-5 · effort high',
      'codex-auto-work did not answer a "reply OK" check.',
      'Try the next candidate.',
      'Tried again — the next start is below.',
    ]);
    expect(task.querySelector('[data-pack-attempts] li')?.textContent).toBe(
      'refused codex-auto-work · gpt-6-astra (probe 45000 ms) — probe_failed: timed out',
    );
  });

  test('with nothing tried, no remedy and nothing asked, says only the refusal', async () => {
    const task = await show(
      start({
        auto: false,
        runtime: undefined,
        model: undefined,
        effort: undefined,
        progress: {
          state: 'done',
          value: { outcome: 'refused', code: 'pack_off', message: 'Pack mode is off.', attempts: [] },
        },
      }),
    );
    expect(lines(task)).toEqual(['Pack mode is off.']);
    expect(task.querySelector('[data-pack-attempts]')).toBeNull();
    expect(task.querySelector('[data-pack-retried]')).toBeNull();
  });
});

describe('a wait no card started, and a recommendation', () => {
  test('a standalone wait names the ferret, how it is doing, and the result', async () => {
    const task = await show(
      {
        kind: 'wait',
        id: 'mvnadia-1',
        progress: { state: 'done', value: { status: 'completed', summary: 'ok', stopped: false } },
      },
      [child],
    );
    expect(task.dataset.packKind).toBe('wait');
    expect(task.dataset.packState).toBe('done');
    expect(task.querySelector('header')?.textContent).toContain('Waited for');
    expect(task.querySelector('[data-pack-live]')?.textContent).toBe('Needs you — Trust this folder?');
    expect(task.querySelector('.fy-pack-section-title')?.textContent).toBe('Result collected');
  });

  test('a recommendation folds the routing prompt and the models usable now under the task, ready or not', async () => {
    const task = await show({
      kind: 'recommend',
      task: 'review the auth change',
      progress: {
        state: 'done',
        value: {
          routing: 'Planning and review → **claude-opus-5-5** at max.\n\nChores → claude-haiku-5-5.',
          source: 'your routing prompt',
          options: [
            {
              ready: true,
              model: 'Claude Opus 5.5',
              id: 'claude-opus-5-5',
              runtime: 'claude-auto-work',
              effort: 'max',
              named: 1,
              quota: '5h 2% · week 46%',
            },
            {
              ready: false,
              model: 'GPT 6 Astra',
              id: 'gpt-6-astra',
              runtime: 'codex-work',
              refusal: 'cli_missing: codex is not installed',
            },
          ],
          next: 'fy new …',
        },
      },
    });
    expect(task.dataset.packKind).toBe('recommend');
    expect(task.querySelector('header')?.textContent).toBe('Asked which model suits');
    expect(task.querySelector('.fy-pack-task')?.textContent).toBe('review the auth change');
    const [routing, models] = [...task.querySelectorAll<HTMLDetailsElement>('.fy-pack-fold')];
    // The prompt is folded to its first line, says where it came from, and opens to the whole as Markdown.
    expect(must(routing, 'the routing prompt').open).toBe(false);
    expect(routing?.querySelector('.fy-pack-fold-label')?.textContent).toBe('Routing prompt');
    expect(routing?.querySelector('.fy-pack-fold-preview')?.textContent).toBe(
      'Planning and review → **claude-opus-5-5** at max.',
    );
    expect(routing?.querySelector('.fy-pack-line')?.textContent).toBe('your routing prompt');
    expect(routing?.querySelector('.fy-pack-fold-body strong')?.textContent).toBe('claude-opus-5-5');
    expect(routing?.textContent).toContain('Chores → claude-haiku-5-5.');
    const fold = must(models, 'the list');
    expect(fold.querySelector('.fy-pack-fold-label')?.textContent).toBe('2 models, 1 ready');
    expect(fold.querySelector('.fy-pack-fold-preview')?.textContent).toBe('Claude Opus 5.5');
    expect([...fold.querySelectorAll('[data-pack-options] li')].map(item => item.textContent)).toEqual([
      'Claude Opus 5.5ready claude-auto-work · claude-opus-5-5 · effort maxnamed 1st in the prompt · quota 5h 2% · week 46%',
      'GPT 6 Astracannot run codex-work · gpt-6-astracli_missing: codex is not installed',
    ]);
    expect(fold.textContent).not.toContain('Nothing can run it here now.');
  });

  test('a recommendation that is asking, failed, unread, or has nothing ready says so', async () => {
    const said = async (progress: Extract<PackCall, { kind: 'recommend' }>['progress'], task: string | null = null) => {
      const boardTask = await show({ kind: 'recommend', task, progress });
      const text = boardTask.textContent ?? '';
      await view?.unmount();
      view = null;
      return text;
    };
    expect(await said({ state: 'running' })).toContain('Asking…');
    expect(await said({ state: 'failed', reason: 'no route' }, '')).toContain('no route');
    expect(await said({ state: 'unread' })).toContain('not recognised');
    expect(await said({ state: 'done', value: { routing: 'Chores → haiku.', options: [] } })).toContain(
      'Nothing can run it here now.',
    );
  });
});

test('a result is the helper’s own words, whose files are the helper’s; the brief is the lead’s', async () => {
  const collected = { state: 'done', value: { status: 'completed', summary: 'Look.', stopped: false } } as const;
  const writer = (card: HTMLElement, words: string) =>
    card.querySelector(words)?.closest('[data-written-by]')?.getAttribute('data-written-by');
  const card = await show(start({ collected }));
  expect(writer(card, '.fy-pack-result-body')).toBe('mvnadia-1');
  expect(card.querySelectorAll('[data-written-by]')).toHaveLength(1);
  await view?.unmount();
  const waited = await show({ kind: 'wait', id: 'mvnadia-1', progress: collected } as PackCall);
  expect(writer(waited, '.fy-pack-result-body')).toBe('mvnadia-1');
});
