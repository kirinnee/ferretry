/**
 * The facts the generated registry carries are exactly what the manifests this `fy` is built with declare: the shell routes,
 * helps and guards from the facts and imports a manifest only for the plugin whose verb runs (`src/lib/facts.ts`), so a
 * fact that drifted from its manifest would route, help or guard a verb the plugin no longer declares.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { factsOf } from '../../src/lib/facts.ts';

describe('the generated registry’s facts', () => {
  it('are what factsOf reads from the Kernel’s manifest', async () => {
    should(registry.kernel.facts).eql(factsOf(await registry.kernel.manifest()));
  });

  it('are what factsOf reads from every plugin’s manifest, under the id the entry carries', async () => {
    should(registry.plugins.length).be.above(0);
    for (const entry of registry.plugins) {
      const manifest = await entry.manifest();
      should(entry.id).equal(manifest.id);
      should(entry.facts).eql(factsOf(manifest));
    }
  });

  it('carry the settings a person can ask for, and no two plugins name one alike', () => {
    const names = [registry.kernel, ...registry.plugins].flatMap(entry =>
      (entry.facts.settables ?? []).map(decl => decl.name),
    );
    should(names).containEql('voice.speed').and.containEql('look.mode');
    should(names.filter((name, at) => names.indexOf(name) !== at)).eql([]);
  });

  it('survive JSON: what the generator prints is what the shell reads', () => {
    for (const entry of [registry.kernel, ...registry.plugins])
      should(JSON.parse(JSON.stringify(entry.facts))).eql(entry.facts);
  });
});

describe('factsOf', () => {
  it('keeps only the route, socket and tool fields the client’s guard reads, and port tokens by name', async () => {
    const withTools = registry.plugins.find(entry => entry.facts.agentTools.length > 0);
    const withNeeds = registry.plugins.find(entry => Object.keys(entry.facts.needs).length > 0);
    if (withTools === undefined || withNeeds === undefined)
      throw new Error('the registry has no plugin with tools and needs');
    for (const route of withTools.facts.routes) should(Object.keys(route).sort()).eql(['caller', 'key']);
    for (const tool of withTools.facts.agentTools) should(Object.keys(tool).sort()).eql(['caller', 'name']);
    for (const token of Object.values(withNeeds.facts.needs)) should(Object.keys(token)).eql(['name']);
  });
});
