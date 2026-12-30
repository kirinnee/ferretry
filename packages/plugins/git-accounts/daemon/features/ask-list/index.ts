import type { ConfigAskList } from '@ferretry/kernel/contract';
import {
  MAX_PROJECT_ACCOUNTS,
  type ProjectInfo,
  ProjectIdSchema,
  type ProjectsApi,
} from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';

/**
 * The Git accounts of a project, as a settings ask sees them (`config.ask-list`): the accounts by the name a person knows them by, the refs the
 * registry keeps, and the one write the person's own route makes (`ProjectsApi.setAccounts`) — made only if the list still stands as it was shown.
 * Names and refs only: nothing here reads or returns a token, a key or an address.
 */
export interface AskListDeps {
  /** Projects as bound now; `undefined` while Projects is off. */
  projects(): ProjectsApi | undefined;
  accounts(): Promise<readonly Pick<GitAccount, 'id' | 'login' | 'host'>[]>;
}

/** The name of an account: its login, and the host when it is not the usual one. */
export const accountName = (account: Pick<GitAccount, 'login' | 'host'>): string =>
  account.host === 'github.com' ? account.login : `${account.login} on ${account.host}`;

const sentence = (text: string): { readonly ok: false; readonly sentence: string } => ({ ok: false, sentence: text });

export function projectAskList(deps: AskListDeps): ConfigAskList {
  const found = async (item: string): Promise<ProjectInfo | undefined> => {
    const id = ProjectIdSchema.safeParse(item);
    return id.success ? await deps.projects()?.find(id.data) : undefined;
  };
  return {
    read: async item => {
      const project = await found(item);
      if (project === undefined) return undefined;
      const known = new Map((await deps.accounts()).map(account => [account.id as string, accountName(account)]));
      const refs = project.accounts ?? [];
      // A link outlives its account: one that is gone is said so, never shown by its id.
      return { names: refs.map(ref => known.get(ref) ?? 'an account that is gone'), refs: [...refs] };
    },
    after: async (item, wished) => {
      if ((await found(item)) === undefined) return sentence('there is no such project');
      if (wished.length > MAX_PROJECT_ACCOUNTS)
        return sentence(`a project links at most ${String(MAX_PROJECT_ACCOUNTS)} Git accounts`);
      const accounts = await deps.accounts();
      const refs: string[] = [];
      const names: string[] = [];
      for (const word of wished) {
        const typed = word.trim().toLowerCase();
        const same = accounts.filter(
          account =>
            account.id === word ||
            account.login.toLowerCase() === typed ||
            accountName(account).toLowerCase() === typed,
        );
        if (same.length === 0) return sentence(`there is no Git account called "${word.slice(0, 60)}"`);
        if (same.length > 1)
          return sentence(`more than one Git account is called "${word.slice(0, 60)}"; say which host it is on`);
        const [account] = same;
        if (account === undefined || refs.includes(account.id)) continue;
        refs.push(account.id);
        names.push(accountName(account));
      }
      return { ok: true, names, refs };
    },
    write: async (item, refs, was) => {
      const projects = deps.projects();
      if (projects === undefined) return sentence('Projects is off, so nothing was linked');
      const id = ProjectIdSchema.safeParse(item);
      if (!id.success) return sentence('there is no such project');
      // The compare with `was` happens inside the registry's own update, in the same step as the write.
      const set = await projects.setAccounts(id.data, refs, was);
      return set.ok ? { ok: true } : sentence(set.error.message);
    },
  };
}
