import { REAL_PROVIDER_PRESET_CATALOG } from '@ferretry/plugin-logins/contract/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';

const AT = '2026-12-22T19:00:00.000Z';
/** Invented: no company made it. */
export const KEY = 'sk-made-up-key-000000';

/** A made-up machine: a vault, logins and one provider that answers `code`. Every call is kept, bodies too. */
export function expressMachine(
  code: 'ok' | 'rejected' | 'unreachable' | 'not_testable',
  vault: string[] = [],
  fail?: string,
) {
  const calls: { route: string; body: unknown }[] = [];
  const logins = new Set<string>();
  const secrets = new Set(vault);
  let staged: { kind: string; id: string } | undefined;
  const client = {
    call: async (route: string, init: { params?: Record<string, string>; body?: unknown } = {}): Promise<unknown> => {
      calls.push({ route, body: init.body });
      if (route === fail) throw new Error(`refused while holding ${KEY}`);
      switch (route) {
        case 'GET /v1/logins/presets':
          return REAL_PROVIDER_PRESET_CATALOG;
        case 'GET /v1/secrets':
          return { secrets: [...secrets].map(name => ({ name })) };
        case 'POST /v1/secrets':
          secrets.add((init.body as { name: string }).name);
          return {};
        case 'DELETE /v1/secrets/:name':
          secrets.delete(init.params?.name ?? '');
          return undefined;
        case 'GET /v1/logins':
          return { format: 1, machine: 'm', logins: [] };
        case 'POST /v1/logins/changes':
          staged = init.body as { kind: string; id: string };
          return { id: 'c1', change: staged, summary: 's', consequences: [], expiresAt: AT, state: 'pending' };
        case 'POST /v1/logins/changes/:changeId/apply':
          if (staged?.kind === 'login.add') logins.add(staged.id);
          else logins.delete(staged?.id ?? '');
          return { outcome: 'applied' };
        case 'POST /v1/logins/:loginId/test':
          return {
            loginId: init.params?.loginId,
            ok: code === 'ok',
            code,
            message: 'It could not be reached.',
            spent: 'nothing',
            at: AT,
          };
        default:
          throw new Error(`no answer for ${route}`);
      }
    },
  };
  return { client: client as unknown as PluginClient, calls, logins, secrets };
}
