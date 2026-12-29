/** The sign of each built-in plugin: every one is an icon the app has, no two share one, and every plugin is covered or named as initials. */
import { describe, expect, it } from 'bun:test';
import { hasIcon } from '@ferretry/app';
import { iconOf, PLUGIN_ICONS, PLUGIN_INITIALS } from '../../../../app/plugins/lib/signs.ts';
import { PLUGIN_PURPOSES } from '../../../../app/plugins/lib/purposes.ts';

/** Built-in plugins that show INITIALS on purpose: the makers (names only), and the small parts nobody draws anywhere else. */
const INITIALS_ONLY: readonly string[] = [
  'acp',
  'antigravity',
  'asks',
  'catalogs',
  'chatgpt-signin',
  'claude-code',
  'codex',
  'copilot',
  'create',
  'ddd',
  'dora',
  'dsh',
  'ferretry-harness',
  'ferrets',
  'gate',
  'kernel',
  'kiro',
  'loops',
  'mailbox',
  'mcp',
  'opencode',
  'plugin-host',
  'proxies',
  'registry-mcp',
  'rounds',
  'tools',
];

describe('the signs of the built-in plugins', () => {
  it('every icon named is in the app set, and no two plugins share one', () => {
    for (const [id, icon] of Object.entries(PLUGIN_ICONS)) expect(hasIcon(icon), `${id}: ${icon}`).toBe(true);
    const icons = Object.values(PLUGIN_ICONS);
    expect(new Set(icons).size).toBe(icons.length);
  });
  it('every plugin with a purpose line has an icon or is named as initials-only, and none is both', () => {
    for (const id of Object.keys(PLUGIN_PURPOSES)) {
      const covered = iconOf(id) !== undefined || INITIALS_ONLY.includes(id);
      expect(covered, `${id} has neither an icon nor a place in INITIALS_ONLY`).toBe(true);
    }
    for (const id of INITIALS_ONLY) expect(iconOf(id), `${id} is both`).toBeUndefined();
  });
  it('the makers have no icon; Codex shows C, whatever its title says', () => {
    for (const id of ['claude-code', 'codex', 'copilot', 'kiro', 'opencode', 'antigravity'])
      expect(iconOf(id)).toBeUndefined();
    expect(PLUGIN_INITIALS.codex).toBe('C');
  });
});
