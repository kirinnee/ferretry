/** Every plugin this build has is sorted: what a ferret may ask for, on and off apart. A new plugin is added to the table on purpose. */
import { describe, it } from 'bun:test';
import { mayAskPlugin, PLUGIN_ASKS } from '@ferretry/kernel/contract';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';

describe('what a ferret may ask for', () => {
  it('names every plugin that can be switched and no other', () => {
    const switched = registry.plugins.filter(plugin => !plugin.facts.core).map(plugin => plugin.id);
    should(Object.keys(PLUGIN_ASKS).sort()).deepEqual([...switched].sort());
  });

  it('never lets a guard be asked off, nor who gets in be asked at all; a plugin nobody sorted is never asked for', () => {
    for (const id of ['warden', 'accounts', 'agenda', 'usage', 'git-accounts', 'access', 'updates', 'logins'])
      should(mayAskPlugin(id, 'off')).equal(false);
    for (const id of ['access', 'connections', 'remotes', 'relocate', 'plugin-host'])
      should(mayAskPlugin(id, 'on')).equal(false);
    for (const id of ['brand-new', 'constructor', '__proto__', 'gate', 'vault']) {
      should(mayAskPlugin(id, 'on')).equal(false);
      should(mayAskPlugin(id, 'off')).equal(false);
    }
    should(mayAskPlugin('board', 'on')).equal(true);
  });

  it('says what an agent, a spender or a door brings', () => {
    for (const id of ['codex', 'kiro', 'packs', 'rounds', 'loops', 'create', 'connector', 'accounts', 'proxies', 'mcp'])
      should(PLUGIN_ASKS[id]?.brings)
        .be.a.String()
        .and.match(/^[A-Z].*\.$/u);
  });
});
