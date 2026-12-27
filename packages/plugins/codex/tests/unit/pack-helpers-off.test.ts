import { describe, it } from 'bun:test';
import should from 'should';
import { codexHelpersOff, codexPackOn } from '../../daemon/lib/fixed-layer.ts';
import { codexWrapperKit } from '../../daemon/lib/runtimes-kit/wrapper.ts';

describe('Pack mode on = Codex helpers off (owner point 92)', () => {
  it('should switch the helpers off with agents.enabled=false and features.multi_agent_v2=false together', () => {
    should(codexHelpersOff()).eql(['-c', 'agents.enabled=false', '-c', 'features.multi_agent_v2=false']);
  });

  it('should read Pack as on only from FY_PACK=1 in an env part', () => {
    should(codexPackOn([{ kind: 'env', env: { FY_PACK: '1' } }])).equal(true);
    should(codexPackOn([{ kind: 'env', env: { FY_PACK: '0' } }])).equal(false);
    should(codexPackOn([])).equal(false);
  });

  it('should add the helper switch to the wrapper only behind FY_PACK=1', () => {
    const lines = codexWrapperKit.wrapper?.questionLines() ?? [];
    should(lines[0]).equal('set -- -c features.default_mode_request_user_input=false "$@"');
    should(lines[1]).containEql('if [ "${FY_PACK:-0}" = 1 ]');
    should(lines[1]).containEql('set -- -c agents.enabled=false -c features.multi_agent_v2=false');
  });
});
