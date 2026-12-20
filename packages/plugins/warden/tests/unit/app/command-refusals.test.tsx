import { expect, test } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { CommandRefusals } from '../../../app/features/warden/command-refusals.tsx';
import { daemonConnection } from '../../../app/lib/machine.ts';
import type { WardenClientFactory } from '../../../app/lib/warden-client-context.tsx';
import type { CommandRefusalView } from '../../../contract/command-overrule.ts';

const connection = daemonConnection({ daemonId: 'one' });
const row = (state: CommandRefusalView['state'] = 'refused'): CommandRefusalView => ({
  id: crypto.randomUUID(),
  ferret: 'builder',
  command: 'git push [masked]',
  at: 1,
  state,
});

test('Activity keeps the masked refusal and Allow once together, sends only its id and shows allowed, used and expired unused', async () => {
  const refused = row();
  let rows = [refused, row('used'), { ...row('expired'), until: 5 }];
  const calls: string[] = [];
  const factory = (async (daemon: Parameters<WardenClientFactory>[0]) => {
    expect(daemon.daemonId).toBe(connection.daemonId);
    return {
      commandRefusals: async () => rows,
      overruleCommand: async (id: string) => {
        calls.push(id);
        rows = rows.map(value => (value.id === id ? { ...value, state: 'allowed' as const } : value));
      },
    };
  }) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    expect(view.container.textContent).toContain('git push [masked]');
    expect(view.container.textContent).toContain('Allowance spent');
    expect(view.container.textContent).toContain('Expired unused');
    await interact(() => must(view.container.querySelector<HTMLButtonElement>('button'), 'Allow once').click());
    expect(calls).toEqual([refused.id]);
    expect(view.container.textContent).toContain('Allowed once');
    expect(view.container.querySelector('button')).toBeNull();
  } finally {
    await view.unmount();
  }
});

test('a refused permission shows its plain reason and leaves the refusal available', async () => {
  const factory = (async () => ({
    commandRefusals: async () => [row()],
    overruleCommand: async () => {
      throw new Error('That refusal expired.');
    },
  })) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    await interact(() => must(view.container.querySelector<HTMLButtonElement>('button'), 'Allow once').click());
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('That refusal expired.');
  } finally {
    await view.unmount();
  }
});

test('an old daemon with no refusal read keeps the section absent', async () => {
  const factory = (async () => ({})) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    expect(view.container.querySelector('section')).toBeNull();
  } finally {
    await view.unmount();
  }
});

test('an unreadable refusal list shows a read failure and offers no act', async () => {
  const factory = (async () => ({
    commandRefusals: async () => {
      throw new Error('unreadable');
    },
  })) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    expect(view.container.textContent).toContain('could not be refreshed');
    expect(view.container.querySelector('button')).toBeNull();
  } finally {
    await view.unmount();
  }
});

test('hidden text offers no act, a pressed Yes is told apart from a spent allowance, a failed note offers a retry, and whitespace is kept', async () => {
  const told = { ...row('allowed'), told: false, command: 'echo  a\n b' };
  const calls: string[] = [];
  const factory = (async () => ({
    commandRefusals: async () => [row('masked'), row('pressed'), told],
    overruleCommand: async (id: string) => {
      calls.push(id);
    },
  })) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    const text = view.container.textContent ?? '';
    expect(text).toContain('Hidden text: it cannot be allowed');
    expect(text).toContain('Yes pressed');
    expect(text).toContain('could not be told yet');
    expect(view.container.querySelectorAll('button')).toHaveLength(1);
    expect(view.container.querySelector('code.whitespace-pre-wrap')).not.toBeNull();
    await interact(() => must(view.container.querySelector<HTMLButtonElement>('button'), 'Tell again').click());
    expect(calls).toEqual([told.id]);
  } finally {
    await view.unmount();
  }
});
