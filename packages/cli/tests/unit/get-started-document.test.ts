import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stampGetStarted } from '@ferretry/std';
import { registry } from '../../src/generated/commands.ts';
import { buildVerbTable } from '../../src/lib/verbs.ts';

/** Onboarding's static page, read as a file: the CLI owns the verbs this test checks the page against. */
const pluginDir = join(import.meta.dir, '../../../plugins/onboarding');
const page = readFileSync(join(pluginDir, 'app/get-started/index.html'), 'utf8');

const decode = (text: string): string =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

const verbs = buildVerbTable(registry).entries.map(entry => entry.line);
const isRegistered = (command: string): boolean =>
  !command.startsWith('fy ') || verbs.some(verb => command === `fy ${verb}` || command.startsWith(`fy ${verb} `));

/** Every command line the stamped page shows, as a reader would copy it (a block is several lines). */
const stampedCommands = (tag: string | undefined): string[] =>
  [...stampGetStarted(page, '5.0.0', tag).matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/gu)].flatMap(match =>
    decode(match[1] ?? '').split('\n'),
  );

describe('the static /get-started document', () => {
  it('is a static page like the landing, built as its own entry, that only forwards to /start', () => {
    expect(page).not.toContain('/src/main.tsx');
    expect(page).not.toContain('type="module"');
    expect(page).not.toContain('rel="manifest"');
    expect(page).toContain('<script src="/start-forward.js"></script>');
  });

  it('shows only registered fy commands, and the start command of Homebrew and Nix is fy setup', () => {
    for (const tag of [undefined, 'v5.0.0']) {
      const commands = stampedCommands(tag);
      expect(commands.filter(command => !isRegistered(command))).toEqual([]);
      expect(commands).toContain('fy setup');
      expect(commands.filter(command => command.includes('fy onboard'))).toEqual([]);
    }
  });

  it('names no version: a preview build has none that is released, and the page only forwards', () => {
    expect(page).not.toContain('%FY_RELEASE_VERSION%');
    expect(stampGetStarted(page, '5.0.0', undefined)).not.toMatch(/Ferretry v\d/u);
  });
});
