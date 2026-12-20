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
  'packages/core/ferrets/app/features/info/info-about.tsx',
  'packages/core/ferrets/app/features/move/change-account.tsx',
  'packages/core/ferrets/app/features/move/convert-harness.tsx',
  'packages/core/ferrets/app/features/new-ferret/new-ferret-page.tsx',
  'packages/core/vault/app/features/input/input-card.tsx',
  'packages/core/vault/app/features/secrets/secrets-card.tsx',
  'packages/plugins/access/app/features/device-notice/new-device-notice.tsx',
  'packages/plugins/access/app/features/pairing/first-passkey-offer.tsx',
  'packages/plugins/access/app/features/pairing/unlock-after-add.tsx',
  'packages/plugins/access/app/features/step-up/step-up-dialog.tsx',
  'packages/plugins/accounts/app/features/accounts/account-detail.tsx',
  'packages/plugins/accounts/app/features/accounts/accounts-screen.tsx',
  'packages/plugins/accounts/app/features/accounts/always-use-line.tsx',
  'packages/plugins/accounts/app/features/accounts/site-detail.tsx',
  'packages/plugins/accounts/app/features/secure-copy/copy-rules-card.tsx',
  'packages/plugins/accounts/app/features/secure-copy/sign-in-rule-suggestion-host.tsx',
  'packages/plugins/accounts/app/features/sign-in-approval/phone-approval-card.tsx',
  'packages/plugins/accounts/app/features/sign-in-approval/recipe-proposal-card.tsx',
  'packages/plugins/accounts/app/features/two-factor/automatic-codes.tsx',
  'packages/plugins/agenda/app/features/agenda/ask-page.tsx',
  'packages/plugins/board/app/views/lane-editor.tsx',
  'packages/plugins/browsers/app/features/browser/browser-login-banner.tsx',
  'packages/plugins/browsers/app/features/browser/unified-browser-surface.tsx',
  'packages/plugins/browsers/app/features/settings/browser-state-line.tsx',
  'packages/plugins/registry/app/features/add-skills/add-skills-page.tsx',
  'packages/plugins/registry/app/features/registries/add-to-registry-sheet.tsx',
  'packages/plugins/registry/app/features/registries/registry-item-row.tsx',
  'packages/plugins/registry/app/features/registries/registries-surface.tsx',
  'packages/plugins/registry/app/features/registries/install-from-file-sheet.tsx',
  'packages/plugins/registry/app/features/registries/share-sheet.tsx',
  'packages/plugins/registry/app/features/registries/versions-sheet.tsx',
  'packages/plugins/registry/app/features/shared/access-refused.tsx',
  'packages/plugins/registry/app/features/shared/join-screen.tsx',
  'packages/plugins/registry/app/features/shared/shared-item-sheet.tsx',
  'packages/plugins/registry/app/features/shared/shared-with-me.tsx',
  'packages/plugins/claude-code/app/features/onboarding/installed-page.tsx',
  'packages/plugins/claude-code/app/views/claude-code-settings.tsx',
  'packages/plugins/claude-code/app/views/prompt-cards.tsx',
  'packages/plugins/codex/app/features/onboarding/installed-page.tsx',
  'packages/plugins/connections/app/features/carrier/carrier-drops-card.tsx',
  'packages/plugins/connections/app/features/carrier/carrier-preference-selector.tsx',
  'packages/plugins/conversation/app/chat/ledger-message.tsx',
  'packages/plugins/conversation/app/chat/transcript-unbound-notice.tsx',
  'packages/plugins/conversation/app/compact-at/compact-at-form.tsx',
  'packages/plugins/conversation/app/composer/composer.tsx',
  'packages/plugins/conversation/app/fork/fork-form.tsx',
  'packages/plugins/conversation/app/questions/question-form.tsx',
  'packages/plugins/conversation/app/queue/queue-page.tsx',
  'packages/plugins/conversation/app/toolbar/hypermedia-panel.tsx',
  'packages/plugins/git-accounts/app/features/accounts/signing-controls.tsx',
  'packages/plugins/git-accounts/app/features/connect/code-card.tsx',
  'packages/plugins/layouts/app/features/layout/layout-settings.tsx',
  'packages/plugins/lessons/app/src/global-lessons.tsx',
  'packages/plugins/lessons/app/src/lesson-row.tsx',
  'packages/plugins/lessons/app/src/lessons-page.tsx',
  'packages/plugins/lessons/app/src/lessons-settings.tsx',
  'packages/plugins/lessons/app/src/scan-dialog.tsx',
  'packages/plugins/mcp/app/views/add-mcp-form.tsx',
  'packages/plugins/mcp/app/views/server-row.tsx',
  'packages/plugins/mcp/app/views/sign-in-section.tsx',
  'packages/plugins/mcp/app/views/sign-in-sheet.tsx',
  'packages/plugins/pulls/app/features/compose/composer.tsx',
  'packages/plugins/relocate/app/features/move-machine.tsx',
  'packages/plugins/runtimes/app/components/runtime-controls.tsx',
  'packages/plugins/runtimes/app/features/fleet/runtimes/install-harness.tsx',
  'packages/plugins/runtimes/app/features/fleet/setup/copy-settings.tsx',
  'packages/plugins/runtimes/app/features/fleet/shell/disable-switch.tsx',
  'packages/plugins/runtimes/app/features/import-kit/your-setup-page.tsx',
  'packages/plugins/runtimes/app/features/import-wizard/import-step.tsx',
  'packages/plugins/runtimes/app/features/import-wizard/tool-page.tsx',
  'packages/plugins/shells/app/views/shells-settings.tsx',
  'packages/plugins/terminals/app/components/session-terminal-deck.tsx',
  'packages/plugins/updates/app/views/install-offer.tsx',
  'packages/plugins/usage/app/features/settings/budget-editor.tsx',
  'packages/plugins/usage/app/features/settings/pricing-settings.tsx',
  'packages/plugins/warden/app/features/onboarding/warden-step-page.tsx',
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
