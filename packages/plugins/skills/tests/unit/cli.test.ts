import { describe, it } from 'bun:test';
import should from 'should';
import cli from '../../cli/index.ts';
import manifest from '../../manifest.ts';

describe('the skill commands', () => {
  it('should say where skills are, never that skills are not built', () => {
    should(cli.instead).match(/skills work/u);
    should(cli.instead).match(/Settings › Profiles/u);
    should(manifest.ui?.settings?.map(tab => tab.label)).containEql('Skills');
    should(cli.instead).match(/Settings › Skills/u);
  });
});
