import { describe, test } from 'bun:test';
import should from 'should';
import { decide, emptyStats, recordCheck, wakeLine, type Observation } from '../../../../contract/index.ts';
import { seen, spec, T0 } from './support.ts';

const clock = (iso: string) => (iso === '2026-12-16T09:02:00.000Z' ? '9:02 AM' : `<${iso}>`);
const rules = spec().rules;

const quietRun = (times: number) => {
  let s = emptyStats(T0);
  for (let i = 0; i < times; i += 1) {
    s = recordCheck(s, seen({ at: i === 0 ? '2026-12-16T09:02:00Z' : '2026-12-16T09:03:00Z', value: 100 }), 'quiet');
  }
  return s;
};
const line = (stats: ReturnType<typeof emptyStats>, observation: Observation) =>
  wakeLine(stats, observation, decide(observation, stats, rules), clock);

describe('wakeLine', () => {
  test('the quiet summary and what this one saw, in the example wording', () => {
    const o = seen({ value: 820, label: 'p99', unit: 'ms' });
    should(line(quietRun(120), o)).equal(
      'Checked 120 times since 9:02 AM, all quiet until now. This one: p99 820 ms, over 500.',
    );
  });

  test('says "1 time" for one quiet check', () => {
    should(line(quietRun(1), seen({ value: 900 }))).startWith('Checked 1 time since 9:02 AM, all quiet until now.');
  });

  test('the first check ever, and a check right after a wake, have no quiet count to report', () => {
    should(line(emptyStats(T0), seen({ value: 900 }))).startWith('This is the first check.');
    const woke = recordCheck(quietRun(3), seen({ value: 900 }), 'wake');
    should(line(woke, seen({ value: 900 }))).startWith('No quiet checks since the last wake.');
  });

  test('the times come from the passed formatter, nothing else', () => {
    const s = recordCheck(emptyStats(T0), seen({ at: '2026-12-16T01:00:00Z' }), 'quiet');
    should(line(s, seen({ value: 900 }))).containEql('<2026-12-16T01:00:00.000Z>');
  });

  test('a failed probe reads as the reason, a broken one says how long', () => {
    const o = seen({ status: 'timeout' });
    const broken = decide(o, { failuresInARow: 2 }, rules);
    should(wakeLine(quietRun(5), o, broken, clock)).endWith('This one: probe broken: timed out, 3 failures in a row.');
    should(line(quietRun(5), seen({ status: 'error' }))).endWith('This one: probe failed.');
  });

  test('an exit code is said once, also when a second rule found something; a value keeps its own place', () => {
    const exit = { kind: 'exit-nonzero' } as const;
    const phrase = { kind: 'contains', text: 'refused', ignoreCase: false } as const;
    const says = (observation: Observation, watched: Parameters<typeof decide>[2]) =>
      wakeLine(quietRun(2), observation, decide(observation, quietRun(2), watched), clock);
    should(says(seen({ exitCode: 1 }), [exit])).endWith('until now. This one: exit code 1.');
    const refused = seen({ exitCode: 1, text: 'connection refused' });
    for (const both of [
      [exit, phrase],
      [phrase, exit],
    ])
      should(says(refused, both)).endWith('This one: exit code 1 and the text held a watched phrase.');
    should(says(seen({ exitCode: 0, text: 'connection refused' }), [exit, phrase])).endWith(
      'This one: exit code 0, the text held a watched phrase.',
    );
    should(says(seen({ exitCode: 1, value: 820 }), [exit])).endWith('This one: 820, exit code 1.');
  });

  test('a doubt wake names what was seen', () => {
    should(line(quietRun(2), seen({ exitCode: 0 }))).endWith(
      'This one: exit code 0, no rule or filter could say it was quiet.',
    );
  });
});
