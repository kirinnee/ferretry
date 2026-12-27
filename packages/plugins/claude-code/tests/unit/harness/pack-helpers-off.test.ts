import { describe, it } from 'bun:test';
import should from 'should';
import {
  CLAUDE_HELPER_TOOLS,
  CLAUDE_NO_QUESTIONS_FLAG,
  claudeDisallowedToolsFlag,
  launchCommand,
} from '../../../daemon/lib/harness/launch.ts';
import { packOn } from '../../../daemon/lib/harness/run.ts';
import { claudeWrapperKit } from '../../../daemon/lib/runtimes-kit/wrapper.ts';

const base = {
  binary: '/opt/bin/claude',
  home: '/fy/agent-homes/f1',
  permissionMode: 'auto' as const,
  conversation: { kind: 'new' as const, id: 'conv-1' },
};
const flagsOf = (argv: readonly string[]): readonly string[] =>
  argv.filter(word => word.startsWith('--disallowed-tools'));

describe('Pack mode on = the helper tools refused (owner point 92)', () => {
  it('should keep the flag exactly as before when Pack is off (the row that proves "as before")', () => {
    should(flagsOf(launchCommand(base))).eql(['--disallowed-tools=AskUserQuestion']);
    should(flagsOf(launchCommand({ ...base, helpersOff: false }))).eql([CLAUDE_NO_QUESTIONS_FLAG]);
  });

  it('should refuse Task, Agent and Workflow in the SAME single flag when Pack is on', () => {
    const flags = flagsOf(launchCommand({ ...base, helpersOff: true }));
    should(flags).eql(['--disallowed-tools=AskUserQuestion,Task,Agent,Workflow']);
    should(CLAUDE_HELPER_TOOLS).eql(['Task', 'Agent', 'Workflow']);
  });

  it("should leave a person's own --disallowed-tools beside it, never replaced", () => {
    const argv = launchCommand({ ...base, helpersOff: true, flags: ['--disallowed-tools=Bash'] });
    should(flagsOf(argv)).eql(['--disallowed-tools=Bash', claudeDisallowedToolsFlag(true)]);
  });

  it('should read Pack as on only from an env part carrying FY_PACK=1', () => {
    should(packOn([{ kind: 'env', env: { FY_PACK: '1' } }])).equal(true);
    should(packOn([{ kind: 'env', env: { FY_PACK: '0' } }])).equal(false);
    should(packOn([])).equal(false);
  });

  it('should write the wrapper line so FY_PACK picks the list at every launch', () => {
    const [line] = claudeWrapperKit.wrapper?.questionLines() ?? [];
    should(line).containEql('FY_PACK:-0');
    should(line).containEql('--disallowed-tools=AskUserQuestion,Task,Agent,Workflow');
    should(line).containEql('else set -- --disallowed-tools=AskUserQuestion "$@"');
  });
});
