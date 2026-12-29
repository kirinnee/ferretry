/** The part of a launch file that has its home settled before the tool starts, as a publish writes it. */
import { describe, expect, it } from 'bun:test';
import { settleLines } from '../../../daemon/lib/wrappers.ts';
import { twoHarnessWorld, wrapperText } from '../../support/two-harness-world.ts';

const textOf = async (over: Parameters<typeof twoHarnessWorld>[0], runtime = 'claude-default') => {
  const { service, plans } = twoHarnessWorld({ wrappersCurrent: async () => false, ...over });
  expect(await service.publishFromFiles()).toBe('applied');
  return wrapperText(plans[0] as never, runtime);
};

describe('a launch file', () => {
  it('should call fy by the path the daemon has beside it, and by its own name only where there is none', async () => {
    const own = await textOf({ fyProgram: async () => "/opt/one two/it's/fy" });
    expect(own).toContain(`exec '/opt/one two/it'\\''s/fy' runtime settle 'claude-default' --pid "$$"`);
    expect(await textOf({ fyProgram: async () => undefined })).toContain("exec '/opt/ferretry/bin/fy' runtime settle");
    expect(own).toContain("FY_HOME='/fy'; export FY_HOME;");
  });

  it('should show itself first, look second, and ask before any secret is read or the tool starts', async () => {
    const text = await textOf({});
    const at = (words: string) => {
      const found = text.indexOf(words);
      expect(found).toBeGreaterThan(-1);
      return found;
    };
    const order = [
      at('export FY_LAUNCH_HOME=$$'),
      at('/.fy/settle-first'),
      at('runtime settle'),
      at('unset FY_LAUNCH_HOME'),
    ];
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(text.lastIndexOf('exec ')).toBeGreaterThan(at('unset FY_LAUNCH_HOME'));
  });

  it('should ask every time where the store decides, and else only where something waits or the file names a place', () => {
    const settle = {
      wrapper: '/bin/work',
      settingsFile: '/h/one/x.json',
      mark: '/h/one/.fy/m',
      stateHome: '/fy',
      fy: 'fy',
    };
    const lines = (first: Parameters<typeof settleLines>[3]['first']) =>
      settleLines('work', 'HOME_OF_IT', '/h/one', { ...settle, first }).join('\n');
    expect(lines({ when: 'always' })).not.toContain('grep');
    expect(lines({ when: 'always' })).not.toContain('/h/one/.fy/m');
    expect(lines({ when: 'asked', words: [] })).toContain("if [ -e '/h/one/.fy/m' ]; then");
    expect(lines({ when: 'asked', words: ['_URL', 'KEY'] })).toContain(
      "if [ -e '/h/one/.fy/m' ] || grep -q -F -e '_URL' -e 'KEY' -- '/h/one/x.json' 2>/dev/null; then",
    );
  });
});
