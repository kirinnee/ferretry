import type { LoginId } from '../../contract/index.ts';
import { LOGINS_CONFIG, LoginChanged } from '../../contract/index.ts';
import { type LoginsFeature, built } from './types.ts';

/**
 * The files are the source of truth (docs/config-files.md): a login file that moved in effect by ANY editor — a
 * hand edit, `fy config`, an agent's config tool, or this plugin's own changes — is announced, so whoever reads
 * the logins (the views, Runtimes' disable-until timer) reads them again. A change made through the changes
 * service is announced by it too; a second word for the same move is one more read, never a wrong one.
 */
export default {
  id: 'file-watch',
  register: f => {
    const { kernel, files, late } = f;
    const { config, events, lifecycle } = kernel;
    let inEffect = files();
    const unwatchFiles = config.watch(LOGINS_CONFIG, () => {
      const next = files();
      for (const id of new Set([...inEffect.keys(), ...next.keys()])) {
        const before = inEffect.get(id);
        const after = next.get(id);
        if (JSON.stringify(before) === JSON.stringify(after)) continue;
        const change = before === undefined ? 'added' : after === undefined ? 'removed' : 'edited';
        events.publish(LoginChanged, { loginId: id as LoginId, change });
        // Add login (and an edit that may have moved its address or key) reads the provider's model list once; a removed
        // login's list goes with it. A refresh never throws and a provider that is down keeps the last list.
        if (change === 'removed') {
          void built(late.modelLists, 'model lists').forget(id);
          // Its last number goes with it: the same name added again may be another account.
          void late.status?.forgetRecord(id);
          // The sign-in counter never resets: a removed login's number moves up, so the same id added again is a new sign-in.
          void late.health?.health.onRemoved(id).catch(() => undefined);
        } else void built(late.modelLists, 'model lists').refresh(id, { force: true });
        // A login that arrives signed in (an import, a copy) says what is left on it before a ferret works on it.
        if (change === 'added') void late.newUsage?.(id, 'file');
      }
      inEffect = next;
    });
    lifecycle.onStop(() => {
      unwatchFiles();
    });
    return undefined;
  },
} satisfies LoginsFeature;
