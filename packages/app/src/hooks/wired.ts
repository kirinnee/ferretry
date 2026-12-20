import type { ContextMenuTarget, PostProcessingTarget } from '@ferretry/kernel/manifest';
import type { HookDecls } from './decls.ts';

/**
 * WHERE A HOOK IS ACTUALLY SHOWN TODAY. A plugin may register for any target the contract names, but only these have a
 * call site in the app; a registration for any other is accepted and shown nowhere. The app says so (`unshownHooks`, on
 * the plugin's row in Settings › Plugins) instead of leaving the author to wonder, and docs/code-plugins.md lists the same.
 * Adding a call site means adding its target here, with the test that reads this list against the call sites.
 */
export const SHOWN_MENU_TARGETS: readonly ContextMenuTarget[] = ['ferret'];
export const SHOWN_TEXT_TARGETS: readonly PostProcessingTarget[] = ['ferret-message', 'agenda-text'];

/** What a plugin asked for that nothing draws yet, as short phrases: `menu rows on task, ask` · `text changes on terminal-output`. */
export function unshownHooks(hooks: HookDecls | undefined): readonly string[] {
  if (hooks === undefined) return [];
  const menus = [...new Set((hooks.contextMenus ?? []).map(decl => decl.on))].filter(
    target => !SHOWN_MENU_TARGETS.includes(target),
  );
  const texts = [...new Set((hooks.postProcessing ?? []).map(decl => decl.on))].filter(
    target => !SHOWN_TEXT_TARGETS.includes(target),
  );
  return [
    ...(menus.length === 0 ? [] : [`menu rows on ${menus.join(', ')}`]),
    ...(texts.length === 0 ? [] : [`text changes on ${texts.join(', ')}`]),
  ];
}
