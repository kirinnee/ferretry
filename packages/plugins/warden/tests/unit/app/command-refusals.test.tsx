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
        return { refusal: id, state: 'allowed' as const, told: true, until: 1 };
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

test('hidden text offers no act, a pressed Yes is told apart from a spent allowance, and whitespace is kept', async () => {
  const kept = { ...row('refused'), command: 'echo  a\n b' };
  const factory = (async () => ({
    commandRefusals: async () => [row('masked'), row('pressed'), kept],
    overruleCommand: async () => ({ refusal: kept.id, state: 'allowed' as const, told: true, until: 1 }),
  })) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    const text = view.container.textContent ?? '';
    expect(text).toContain('Hidden text: it cannot be allowed');
    expect(text).toContain('Yes pressed');
    expect(view.container.querySelectorAll('button')).toHaveLength(1);
    expect(view.container.querySelector('code.whitespace-pre-wrap')).not.toBeNull();
  } finally {
    await view.unmount();
  }
});

test('when the Mailbox could not take the note the plain sentence is shown and no resend is offered', async () => {
  const refused = row();
  let rows = [refused];
  const factory = (async () => ({
    commandRefusals: async () => rows,
    overruleCommand: async (id: string) => {
      rows = rows.map(value => (value.id === id ? { ...value, state: 'allowed' as const } : value));
      return {
        refusal: id,
        state: 'allowed' as const,
        told: false,
        until: 1_800_000_900_000,
      };
    },
  })) as unknown as WardenClientFactory;
  const view = await mount(<CommandRefusals connection={connection} createClient={factory} />);
  try {
    await interact(() => must(view.container.querySelector<HTMLButtonElement>('button'), 'Allow once').click());
    expect(view.container.querySelector('[role="alert"]')?.textContent).toMatch(/the allowance still runs until \d/u);
    expect(view.container.querySelector('[role="alert"]')?.textContent).not.toContain('UTC');
    expect(view.container.querySelector('button')).toBeNull();
  } finally {
    await view.unmount();
  }
});
