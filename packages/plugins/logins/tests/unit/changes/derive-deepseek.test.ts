import { describe, it } from 'bun:test';
import should from 'should';
import { deriveLoginChange } from '../../../daemon/lib/changes/derive.ts';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { DEEPSEEK_LOGIN_AS_PERSISTED, DEEPSEEK_LOGIN_AS_STAGED } from '../../../contract/testing/index.ts';

describe('the DeepSeek login, from what the CLI stages to what the daemon persists', () => {
  it('should derive exactly the persisted fixture other packages start a ferret on (the fixture fails if the derivation changes)', () => {
    const edit = deriveLoginChange(new Map(), { kind: 'login.add', id: 'ds', ...DEEPSEEK_LOGIN_AS_STAGED } as never, {
      machineName: 'this machine',
      presets: builtInPresets(),
      usedBy: () => [],
    });

    should(edit.writes).eql([{ id: 'ds', patch: DEEPSEEK_LOGIN_AS_PERSISTED }]);
    // The persisted file holds the key as a reference only, in the half each tool reads it from.
    should(JSON.stringify(edit.writes)).not.containEql('sk-');
    should(DEEPSEEK_LOGIN_AS_PERSISTED.codex.env.DEEPSEEK_API_KEY).equal('${secret:DEEPSEEK_API_KEY}');
  });
});
