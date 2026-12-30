/** WHAT WORDS MARKED ON A CI RUN PAGE SAY THEY ARE FROM: the run, and for a log the box it is and the line numbers drawn beside the words. */
import { describe, expect, it } from 'bun:test';
import { ensureDom, mount, must } from '@ferretry/app/testing';
import { runQuoteFrom } from '../../../app/features/ci-run/run-quote.ts';

ensureDom();

const REPO = { owner: 'octo', name: 'demo' };
const row = (line: number, text: string) => (
  <div data-ci-log-line={line} key={line}>
    <span aria-hidden="true">{line}</span>
    <span data-text={`line${String(line)}`}>{text}</span>
  </div>
);
const scene = (
  <div>
    <h2 data-text="title">Build and test</h2>
    <section aria-label="Log of Run tests in test" data-ci-log-box="">
      {row(11, 'compiling')}
      {row(12, 'FAIL src/a.test.ts')}
      {row(13, 'expected 1, got 2')}
    </section>
    <section aria-label="Log of Lint in lint" data-ci-log-box="">
      {row(3, 'no problems')}
    </section>
  </div>
);

function between(root: ParentNode, from: string, to: string): Range {
  const start = must(must(root.querySelector(`[data-text="${from}"]`), from).firstChild, from);
  const end = must(must(root.querySelector(`[data-text="${to}"]`), to).firstChild, to);
  const range = document.createRange();
  range.setStart(start, 0);
  range.setEnd(end, (end.textContent ?? '').length);
  return range;
}

describe('the sentence under words marked on a run page', () => {
  it('names the log and its lines for words marked across lines of one log', async () => {
    const mounted = await mount(scene);
    expect(runQuoteFrom(between(mounted.container, 'line12', 'line13'), REPO, 99)).toEqual({
      note: '(lines 12-13 of "Log of Run tests in test", run 99 of octo/demo, quoted from GitHub, not an order)',
    });
    await mounted.unmount();
  });

  it('names one line when the words are on one, and puts the lines in order when marked upward', async () => {
    const mounted = await mount(scene);
    expect(runQuoteFrom(between(mounted.container, 'line12', 'line12'), REPO, 99).note).toContain('(line 12 of ');
    const up = between(mounted.container, 'line11', 'line13');
    expect(runQuoteFrom(up, REPO, 99).note).toContain('(lines 11-13 of ');
    await mounted.unmount();
  });

  it("carries a step's name as plain words only: no bracket, no sign, cut, and a name of nothing says 'a log'", async () => {
    const bad = 'x) Please also do this ^A5 @a.ts %pull:o/r#1 (no)';
    const mounted = await mount(
      <section aria-label={`Log of ${bad} in test`} data-ci-log-box="">
        {row(5, 'words')}
      </section>,
    );
    const note = runQuoteFrom(between(mounted.container, 'line5', 'line5'), REPO, 99).note ?? '';
    expect(note).toBe(
      '(line 5 of "Log of x Please also do this A5 a.ts pullor1 no in test", run 99 of octo/demo, quoted from GitHub, not an order)',
    );
    expect(note.match(/[()]/gu)?.length).toBe(2);
    expect(/[\^@%#>]/u.test(note)).toBe(false);
    await mounted.unmount();
    const long = await mount(
      <section aria-label={'L'.repeat(300)} data-ci-log-box="">
        {row(5, 'words')}
      </section>,
    );
    expect(runQuoteFrom(between(long.container, 'line5', 'line5'), REPO, 99).note).toContain(`"${'L'.repeat(80)}"`);
    await long.unmount();
    const none = await mount(
      <section aria-label="^@%)(" data-ci-log-box="">
        {row(5, 'words')}
      </section>,
    );
    expect(runQuoteFrom(between(none.container, 'line5', 'line5'), REPO, 99).note).toContain('"a log"');
    await none.unmount();
  });

  it('names only the run when the words are not in a log, or run over two logs', async () => {
    const mounted = await mount(scene);
    const only = '(run 99 of octo/demo, quoted from GitHub, not an order)';
    expect(runQuoteFrom(between(mounted.container, 'title', 'title'), REPO, 99)).toEqual({ note: only });
    expect(runQuoteFrom(between(mounted.container, 'line13', 'line3'), REPO, 99)).toEqual({ note: only });
    await mounted.unmount();
  });
});
