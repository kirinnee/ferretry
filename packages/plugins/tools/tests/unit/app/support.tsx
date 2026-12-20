import { interact, must } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ToolInstallRow, ToolPackageSummary } from '../../../contract/index.ts';

export const PROJECT = '11111111-2222-4333-8444-555555555555';
export const OTHER = '66666666-7777-4888-8999-000000000000';
export const AT = '2026-12-20T10:00:00.000Z';

export interface Call {
  readonly route: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly headers?: unknown;
  readonly quiet?: boolean;
}

/** A shell client with no daemon behind it: every call is recorded and answered from a script; an `Error` reply is thrown. */
export function recordingClient(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  const client = {
    call: async (route: string, init?: Omit<Call, 'route'>) => {
      const call: Call = { route, ...init };
      calls.push(call);
      const answer = await reply(call);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as Pick<PluginClient, 'call'>;
  return { calls, client };
}

export const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

export const click = async (element: Element | null | undefined, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await interact(() => target.click());
  await settle();
};

export const typeInto = async (element: Element | null, value: string): Promise<void> => {
  const field = must(element as HTMLInputElement | null, 'the field');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};

export const project = (id: string, name: string, path: string) => ({
  id,
  name,
  path,
  source: 'existing-folder' as const,
  createdAt: AT,
});

export const summary = (name: string, extra: Partial<ToolPackageSummary> = {}): ToolPackageSummary => ({
  name,
  describe: `what ${name} does`,
  flake: { ref: `nixpkgs#${name}`, lock: `sha256-${'a'.repeat(43)}=` },
  setup: { kind: 'none' },
  secrets: [],
  expiry: 'never',
  selfMaintaining: false,
  skillFiles: 1,
  installs: 0,
  pending: false,
  ...extra,
});

export const install = (tool: string, extra: Partial<ToolInstallRow> = {}): ToolInstallRow => ({
  project: { id: PROJECT, name: 'ferretry' },
  tool,
  install: 'main',
  label: `${tool} · main`,
  default: true,
  signIn: 'ok',
  addedAt: AT as ToolInstallRow['addedAt'],
  setup: 'none',
  expiry: 'never',
  selfMaintaining: false,
  secrets: [],
  ...extra,
});

export const ferret = (id: string, folder: string, stateAt = AT, state = 'idle') => ({
  id,
  name: id,
  folder,
  state,
  stateAt,
});
