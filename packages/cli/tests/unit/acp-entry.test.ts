import { describe, it } from 'bun:test';
import should from 'should';
import { acpInvocation, entrySlice } from '../../src/lib/entry/route.ts';

describe('entrySlice for `acp`', () => {
  it('sends every `acp` to the slim root, whatever else is on the line, so the root can refuse it', () => {
    for (const args of [['acp'], ['acp', 'extra'], ['acp', '--bogus'], ['--as-owner', 'acp']])
      should(entrySlice(args)).equal('agent-stdio');
  });

  it('reads --as-owner before the verb and the words after it', () => {
    should(acpInvocation(['acp'])).eql({ asOwner: false, rest: [] });
    should(acpInvocation(['--as-owner', 'acp'])).eql({ asOwner: true, rest: [] });
    should(acpInvocation(['acp', 'x', 'y'])).eql({ asOwner: false, rest: ['x', 'y'] });
  });

  it('leaves help, an unknown leading flag and every other verb on the full path; mcp serve keeps its own slice', () => {
    for (const args of [
      ['acp', '--help'],
      ['acp', '-h'],
      ['--help', 'acp'],
      ['--bogus', 'acp'],
      ['acpx'],
      ['terminal', 'acp'],
      [],
    ])
      should(entrySlice(args)).equal('full');
    should(entrySlice(['mcp', 'serve'])).equal('mcp-serve');
  });
});
