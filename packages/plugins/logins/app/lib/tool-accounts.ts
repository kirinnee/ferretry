/**
 * The own accounts of the tools that sign in by themselves (Kiro), as the app reads and changes them: `/v1/logins/tool`. A row is a name,
 * the tool's own yes or no and one sentence; nothing here is a path or a token.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LoginChanged,
  TOOL_LOGIN_USED,
  ToolLoginAddSchema,
  ToolLoginChangedSchema,
  ToolLoginEditSchema,
  type ToolLoginEdit,
  type ToolLoginList,
  ToolLoginListSchema,
  type ToolLoginView,
} from '../../contract/index.ts';
import { type LoginsClient, refusalCode, refusalSentence } from './client.ts';
import { readLogins } from './logins-api.ts';
import { freeLoginId } from './logins-view.ts';

const readToolAccounts = async (client: LoginsClient): Promise<ToolLoginList> =>
  ToolLoginListSchema.parse(await client.call('GET /v1/logins/tool', { quiet: true }));

/** How many ids are asked for before the machine's own sentence is shown: each one passed over was an earlier account of the same name. */
const IDS_TO_TRY = 20;

/** Makes an empty slot with this name and answers its id: the next one when a ferret still has the first from an account that is gone. A name with an @ in it is an address: it stays the label and is no part of the id. */
export async function addToolAccount(client: LoginsClient, tool: string, label: string): Promise<string> {
  const [{ logins }, { toolLogins }] = await Promise.all([readLogins(client), readToolAccounts(client)]);
  const taken = new Set([...logins, ...toolLogins].map(login => login.id as string));
  for (let tries = 1; ; tries += 1) {
    const id = freeLoginId(tool, label.includes('@') ? 'other' : label, taken);
    try {
      await client.call('POST /v1/logins/tool', { body: ToolLoginAddSchema.parse({ id, harness: tool, label }) });
      return id;
    } catch (error) {
      if (refusalCode(error) !== TOOL_LOGIN_USED || tries === IDS_TO_TRY) throw error;
      taken.add(id);
    }
  }
}

export const editToolAccount = async (client: LoginsClient, id: string, edit: ToolLoginEdit): Promise<void> => {
  await client.call('PATCH /v1/logins/tool/:loginId', {
    params: { loginId: id },
    body: ToolLoginEditSchema.parse(edit),
  });
};

/** `true`: the account is gone, but its folder is still there. */
export const removeToolAccount = async (client: LoginsClient, id: string): Promise<boolean> =>
  ToolLoginChangedSchema.parse(await client.call('DELETE /v1/logins/tool/:loginId', { params: { loginId: id } }))
    .folderStays === true;

export const accountName = (account: Pick<ToolLoginView, 'id' | 'label'>): string => account.label ?? account.id;

type ToolAccountsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly list: ToolLoginList };

/** The list, read when the page opens, after every change of this page and when the machine says that a login changed. Never by a clock. */
export function useToolAccounts(client: LoginsClient): readonly [ToolAccountsState, () => Promise<void>] {
  const [state, setState] = useState<ToolAccountsState>({ kind: 'loading' });
  const reads = useRef(0);
  const reload = useCallback(async (): Promise<void> => {
    reads.current += 1;
    const mine = reads.current;
    try {
      const list = await readToolAccounts(client);
      if (mine === reads.current) setState({ kind: 'ready', list });
    } catch (error) {
      // What is on screen stays: only a page that has nothing yet says why.
      if (mine === reads.current)
        setState(shown => (shown.kind === 'ready' ? shown : { kind: 'failed', sentence: refusalSentence(error) }));
    }
  }, [client]);
  useEffect(() => {
    void reload();
    const stop = client.subscribe?.(LoginChanged, () => void reload());
    return () => {
      reads.current += 1;
      if (typeof stop === 'function') stop();
    };
  }, [client, reload]);
  return [state, reload];
}
