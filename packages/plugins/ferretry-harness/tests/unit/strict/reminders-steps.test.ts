import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';
import { applyReminders } from '../../../agent/modes/strict/reminders.ts';
import { isLastStep, MAX_STEPS_PROMPT, withMaxSteps } from '../../../agent/modes/strict/steps.ts';
import { assistant, text, user } from './support.ts';

const file = (name: string): string =>
  readFileSync(new URL(`../../../agent/modes/strict/prompts/${name}`, import.meta.url), 'utf8');
const classic = { kind: 'classic' } as const;

describe('applyReminders (classic plan mode)', () => {
  it('should append plan.txt as a synthetic part of the LAST user message while the agent is plan', () => {
    const messages = [user('u1', 'one'), assistant('a1', [text('ok')]), user('u2', 'two')];
    const out = applyReminders({ messages, agent: 'plan', planMode: classic });
    expect(out[0]).toBe(messages[0]);
    expect(out[1]).toBe(messages[1]);
    expect(out[2]?.parts).toEqual([text('two'), { type: 'text', text: file('plan.txt'), synthetic: true }]);
  });

  it('should append build-switch.txt when the agent is build and an earlier assistant ran as plan', () => {
    const messages = [
      user('u1', 'plan it'),
      assistant('a1', [text('plan')], { agent: 'plan' }),
      user('u2', 'now build'),
    ];
    const out = applyReminders({ messages, agent: 'build', planMode: classic });
    expect(out[2]?.parts.at(-1)).toEqual({ type: 'text', text: file('build-switch.txt'), synthetic: true });
    expect(out[2]?.parts).toHaveLength(2);
  });

  it('should add nothing for a build agent that never planned, and nothing without a user message', () => {
    const messages = [user('u1', 'x'), assistant('a1', [text('y')])];
    expect(applyReminders({ messages, agent: 'build', planMode: classic })).toEqual(messages);
    expect(applyReminders({ messages: [assistant('a1', [text('y')])], agent: 'plan', planMode: classic })).toHaveLength(
      1,
    );
  });

  it('should not edit the messages it was given', () => {
    const messages = [user('u1', 'x')];
    applyReminders({ messages, agent: 'plan', planMode: classic });
    expect(messages[0]?.parts).toHaveLength(1);
  });
});

describe('applyReminders (plan-file mode)', () => {
  it('should append plan-mode.txt with a "no plan file" note on the first plan turn', () => {
    const out = applyReminders({
      messages: [user('u1', 'x')],
      agent: 'plan',
      planMode: { kind: 'plan-file', path: '/p/plan.md', exists: false },
    });
    const part = out[0]?.parts.at(-1);
    expect(part).toEqual({
      type: 'text',
      synthetic: true,
      text: file('plan-mode.txt').replace(
        '${planInfo}',
        'No plan file exists yet. You should create your plan at /p/plan.md using the write tool.',
      ),
    });
  });

  it('should note an existing plan file, and keep a `$` in its path literal', () => {
    const out = applyReminders({
      messages: [user('u1', 'x')],
      agent: 'plan',
      planMode: { kind: 'plan-file', path: '/p/$&plan.md', exists: true },
    });
    expect(out[0]?.parts.at(-1)).toMatchObject({
      text: expect.stringContaining(
        'A plan file already exists at /p/$&plan.md. You can read it and make incremental edits using the edit tool.',
      ),
    });
  });

  it('should add nothing on later plan turns', () => {
    const messages = [user('u1', 'x'), assistant('a1', [text('y')], { agent: 'plan' }), user('u2', 'z')];
    expect(
      applyReminders({ messages, agent: 'plan', planMode: { kind: 'plan-file', path: '/p', exists: true } }),
    ).toEqual(messages);
  });

  it('should switch to build with the plan file named when it exists', () => {
    const messages = [user('u1', 'x'), assistant('a1', [text('y')], { agent: 'plan' }), user('u2', 'go')];
    const out = applyReminders({
      messages,
      agent: 'build',
      planMode: { kind: 'plan-file', path: '/p/plan.md', exists: true },
    });
    expect(out[2]?.parts.at(-1)).toMatchObject({
      text: `${file('build-switch.txt')}\n\nA plan file exists at /p/plan.md. You should execute on the plan defined within it`,
    });
    const plain = applyReminders({
      messages,
      agent: 'build',
      planMode: { kind: 'plan-file', path: '/p/plan.md', exists: false },
    });
    expect(plain[2]?.parts.at(-1)).toMatchObject({ text: file('build-switch.txt') });
  });
});

describe('the max-steps prompt', () => {
  it('should be the last step exactly when step reaches maxSteps', () => {
    expect(isLastStep(2, 3)).toBe(false);
    expect(isLastStep(3, 3)).toBe(true);
    expect(isLastStep(4, 3)).toBe(true);
    expect(isLastStep(1_000_000, undefined)).toBe(false);
  });

  it('should append a user-side system-reminder after every model message on the last step only', () => {
    const messages = [user('u1', 'x'), assistant('a1', [text('y')])];
    expect(withMaxSteps(messages, false, 'm')).toBe(messages);
    const out = withMaxSteps(messages, true, 'm');
    expect(out).toHaveLength(3);
    expect(out.at(-1)).toMatchObject({
      id: 'm',
      role: 'user',
      parts: [{ type: 'text', text: `<system-reminder>\n${MAX_STEPS_PROMPT}\n</system-reminder>`, synthetic: true }],
    });
    expect(messages).toHaveLength(2);
  });

  it('should never end the request on an assistant message (a prefill), and join a trailing user message', () => {
    const out = withMaxSteps([user('u1', 'x')], true, 'm');
    expect(out).toHaveLength(1);
    expect(out[0]?.parts).toHaveLength(2);
    expect(out[0]?.parts[1]).toMatchObject({ synthetic: true });
  });
});
