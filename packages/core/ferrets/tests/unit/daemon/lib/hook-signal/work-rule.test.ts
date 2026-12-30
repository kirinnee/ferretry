import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretId, FerretWorkRule } from '../../../../../contract/index.ts';
import { hookOutput, WORK_RULE_WAIT_MS, wordOfRules } from '../../../../../daemon/lib/hook-signal/work-rule.ts';

const F1 = 'f1' as FerretId;
const never = async (): Promise<never> => await new Promise<never>(() => undefined);

/** The rules asked, with a clock that never ends a wait unless the row says so. */
const ask = (rules: readonly Partial<FerretWorkRule>[], options: { readonly late?: boolean } = {}) => {
  const warned: string[] = [];
  const waited: number[] = [];
  const ports = {
    rules: () =>
      rules.map(rule => ({ note: async () => undefined, handOver: async () => undefined, ...rule }) as FerretWorkRule),
    sleep: async (ms: number) => {
      waited.push(ms);
      if (options.late !== true) await never();
    },
    warn: (sentence: string) => void warned.push(sentence),
  };
  return { ports, warned, waited };
};

describe('the word of whoever keeps a ferret’s work', () => {
  it('should ask about the ferret at its moment, join every note and take the first refusal alone', async () => {
    const asked: string[] = [];
    const rule = (name: string): FerretWorkRule => ({
      note: async ferret => (asked.push(`note ${ferret}`), ` note of ${name} `),
      handOver: async ferret => (asked.push(`hand-over ${ferret}`), `no, says ${name}`),
    });
    const { ports, warned } = ask([rule('one'), rule('two')]);

    should(await wordOfRules(ports, F1, 'prompt')).equal('note of one\nnote of two');
    should(await wordOfRules(ports, F1, 'hand-over')).equal('no, says one');
    should(asked).eql(['note f1', 'note f1', 'hand-over f1', 'hand-over f1']);
    should(warned).eql([]);
  });

  it('should say nothing when nobody keeps it, or when nobody has a word', async () => {
    should(await wordOfRules(ask([]).ports, F1, 'hand-over')).equal(undefined);
    should(await wordOfRules(ask([{}, { handOver: async () => '  ' }]).ports, F1, 'hand-over')).equal(undefined);
  });

  it('should let the ferret go on when a rule breaks, and log the moment without a word of what broke', async () => {
    const broken = async (): Promise<string> => {
      throw new TypeError('git commit -m "the text of the ferret"');
    };
    const { ports, warned } = ask([{ handOver: broken }]);
    should(await wordOfRules(ports, F1, 'hand-over')).equal(undefined);
    should(warned).eql(['a work rule could not answer f1 (hand-over): TypeError']);
  });

  it('should wait for all of them at once: two slow ones cost one wait', async () => {
    const order: string[] = [];
    const slow = (name: string) => ({
      note: async () => {
        order.push(`asked ${name}`);
        await Bun.sleep(1);
        order.push(`said ${name}`);
        return name;
      },
    });
    should(await wordOfRules(ask([slow('one'), slow('two')]).ports, F1, 'prompt')).equal('one\ntwo');
    should(order.slice(0, 2)).eql(['asked one', 'asked two']);
  });

  it('should let the ferret go on when a rule is late, inside the time a harness waits for the daemon', async () => {
    const { ports, warned, waited } = ask([{ handOver: never }, { handOver: never }], { late: true });
    should(await wordOfRules(ports, F1, 'hand-over')).equal(undefined);
    should(waited).eql([WORK_RULE_WAIT_MS, WORK_RULE_WAIT_MS]);
    should(WORK_RULE_WAIT_MS).be.below(2_000);
    should(warned).have.length(2);
  });
});

describe('the word as the output of a harness’s hook', () => {
  it('should add a note beside the message, and refuse a hand-over with its reason', () => {
    should(hookOutput('prompt', 'triage it')).eql({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'triage it' },
    });
    should(hookOutput('hand-over', 'not yet')).eql({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'not yet',
      },
    });
  });

  it('should decide nothing when there is no word: never an "allow", which would skip the person’s own question', () => {
    should(hookOutput('prompt', undefined)).eql({});
    should(hookOutput('hand-over', undefined)).eql({});
  });
});
