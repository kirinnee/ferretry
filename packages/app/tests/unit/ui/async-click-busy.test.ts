/**
 * B5-24 ratchet: a button that starts async work must show it (`ActionButton`, or `Button` with `busy`).
 *
 * `MOVED` lists the files whose audit rows are done (audit: briefs b5-24-audit.md). In those files a `<button>` or
 * `<Button>` whose `onClick` starts async work (an `async` handler, `void f()`, `.then(`, `await`) and has no `busy` prop
 * fails here. A PR that moves more files adds them to the list; nothing leaves it.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSync } from 'oxc-parser';

const REPO = resolve(import.meta.dir, '../../../../..');

const MOVED: readonly string[] = [
  'packages/core/vault/app/features/input/input-card.tsx',
  'packages/core/vault/app/features/secrets/secrets-card.tsx',
  'packages/plugins/accounts/app/features/accounts/account-detail.tsx',
  'packages/plugins/accounts/app/features/accounts/accounts-screen.tsx',
  'packages/plugins/accounts/app/features/accounts/always-use-line.tsx',
  'packages/plugins/accounts/app/features/accounts/site-detail.tsx',
  'packages/plugins/accounts/app/features/secure-copy/copy-rules-card.tsx',
  'packages/plugins/accounts/app/features/secure-copy/sign-in-rule-suggestion-host.tsx',
  'packages/plugins/accounts/app/features/sign-in-approval/phone-approval-card.tsx',
  'packages/plugins/accounts/app/features/sign-in-approval/recipe-proposal-card.tsx',
  'packages/plugins/accounts/app/features/two-factor/automatic-codes.tsx',
  'packages/plugins/browsers/app/features/browser/browser-login-banner.tsx',
  'packages/plugins/catalogs/app/features/add-skills/add-skills-page.tsx',
  'packages/plugins/catalogs/app/features/catalogs/add-to-catalog-sheet.tsx',
  'packages/plugins/catalogs/app/features/catalogs/catalog-item-row.tsx',
  'packages/plugins/catalogs/app/features/catalogs/catalogs-surface.tsx',
  'packages/plugins/catalogs/app/features/catalogs/install-from-file-sheet.tsx',
  'packages/plugins/catalogs/app/features/catalogs/share-sheet.tsx',
  'packages/plugins/catalogs/app/features/catalogs/versions-sheet.tsx',
  'packages/plugins/catalogs/app/features/shared/access-refused.tsx',
  'packages/plugins/catalogs/app/features/shared/join-screen.tsx',
  'packages/plugins/catalogs/app/features/shared/shared-item-sheet.tsx',
  'packages/plugins/catalogs/app/features/shared/shared-with-me.tsx',
  'packages/plugins/claude-code/app/features/onboarding/installed-page.tsx',
  'packages/plugins/codex/app/features/onboarding/installed-page.tsx',
  'packages/plugins/git-accounts/app/features/connect/code-card.tsx',
  'packages/plugins/lessons/app/src/global-lessons.tsx',
  'packages/plugins/runtimes/app/components/runtime-controls.tsx',
  'packages/plugins/runtimes/app/features/fleet/runtimes/install-harness.tsx',
  'packages/plugins/runtimes/app/features/fleet/setup/copy-settings.tsx',
  'packages/plugins/runtimes/app/features/fleet/shell/disable-switch.tsx',
  'packages/plugins/runtimes/app/features/import-kit/your-setup-page.tsx',
  'packages/plugins/runtimes/app/features/import-wizard/import-step.tsx',
  'packages/plugins/runtimes/app/features/import-wizard/tool-page.tsx',
  'packages/plugins/usage/app/features/settings/pricing-settings.tsx',
];

interface Node {
  readonly type?: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const STARTS_WORK = /\basync\b|\bawait\b|\bvoid\s+[\w.]+\(|\.then\(/;

/** `file:line <tag>` for each button whose click starts async work and which shows no busy state. */
export function unbusyAsyncClicks(file: string, source: string): string[] {
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const item = node as Node;
    if (item.type === 'JSXOpeningElement') {
      const name = item.name as Node;
      const tag = source.slice(name.start, name.end);
      if (tag === 'button' || tag === 'Button') {
        const attributes = (
          item.attributes as readonly { type: string; name?: { name: string }; value?: Node }[]
        ).filter(attribute => attribute.type === 'JSXAttribute');
        const click = attributes.find(attribute => attribute.name?.name === 'onClick');
        const busy = attributes.some(attribute => attribute.name?.name === 'busy');
        if (click?.value !== undefined && !busy && STARTS_WORK.test(source.slice(click.value.start, click.value.end))) {
          found.push(`${file}:${source.slice(0, item.start).split('\n').length} <${tag}>`);
        }
      }
    }
    for (const [key, value] of Object.entries(item)) if (key !== 'parent') visit(value);
  };
  visit(parseSync(file, source).program);
  return found;
}

describe('async clicks show a busy state (B5-24)', () => {
  it('the scan finds an async click with no busy state, and passes one that has it', () => {
    const bad = `export const A = () => <Button onClick={() => void save()}>Save</Button>;`;
    const good = `export const A = () => <Button busy={saving} onClick={() => void save()}>Save</Button>;`;
    const sync = `export const A = () => <Button onClick={() => setOpen(true)}>Open</Button>;`;
    expect(unbusyAsyncClicks('x.tsx', bad)).toHaveLength(1);
    expect(unbusyAsyncClicks('x.tsx', good)).toEqual([]);
    expect(unbusyAsyncClicks('x.tsx', sync)).toEqual([]);
  });

  it('every moved file has no async click without a busy state', () => {
    const found = MOVED.flatMap(file => unbusyAsyncClicks(file, readFileSync(resolve(REPO, file), 'utf8')));
    expect(found).toEqual([]);
  });
});
