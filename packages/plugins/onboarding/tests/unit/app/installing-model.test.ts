import { describe, expect, it } from 'bun:test';
import type { InstallRow } from '@ferretry/app/ui';
import { installingWords } from '../../../app/features/setup-flow/installing-model.ts';

const row = (stage: InstallRow['stage'], extra: Partial<InstallRow> = {}): InstallRow => ({
  key: 'codex',
  label: 'Codex',
  stage,
  ...extra,
});

describe('the heading, the line and the ferret', () => {
  const what = { plural: 'coding agents', byName: true } as const;
  it('names the page, and one program by its label', () => {
    expect(installingWords([row('installing'), row('waiting')], what).title).toBe('Installing your coding agents');
    expect(installingWords([row('installing')], what).title).toBe('Installing Codex');
    expect(installingWords([row('installing')], { plural: 'tools', byName: false }).title).toBe(
      'Installing your tools',
    );
  });
  it('asks for patience, and says "All ready." when everything is ready', () => {
    expect(installingWords([row('installing')], what).line).toBe(
      'This can take a few minutes. You do not have to do anything.',
    );
    expect(installingWords([row('done'), row('done')], what).line).toBe('All ready.');
    // and the title says so too, not "Installing..."
    expect(installingWords([row('done'), row('done')], what).title).toBe('Your coding agents are ready');
    expect(installingWords([row('done')], what).title).toBe('Codex is ready');
    expect(installingWords([row('done')], { plural: 'tools', byName: false }).title).toBe('Your tools are ready');
  });
  it('says how many did not install once the others have run to their end', () => {
    expect(installingWords([row('failed'), row('done')], what).title).toBe('One did not install');
    expect(installingWords([row('failed'), row('failed'), row('done')], what).title).toBe('Two did not install');
    // while another still runs, the page is still working
    expect(installingWords([row('failed'), row('installing')], what).title).toBe('Installing your coding agents');
  });
});
