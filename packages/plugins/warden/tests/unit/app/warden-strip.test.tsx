import { InstantSchema } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import { WardenStrip } from '../../../app/features/warden/warden-strip.tsx';
import { mount } from '@ferretry/app/testing';
import {
  wardenAccount,
  wardenAction,
  wardenFlag,
  wardenInvestigation,
  wardenConfig,
  wardenFailover,
  wardenStatus,
} from '../../support/app/warden.ts';

const NOW = Date.parse('2026-07-31T12:00:00.000Z');
const SWEPT = '2026-07-31T11:58:00.000Z';

describe('WardenStrip', () => {
  it('should render nothing at all when the status is unknown', async () => {
    // Arrange
    const view = await mount(<WardenStrip status={null} />);
    try {
      // Act
      const html = view.container.innerHTML;

      // Assert
      expect(html).toBe('');
    } finally {
      await view.unmount();
    }
  });

  it('should read clean and settled when the last sweep left nobody waiting', async () => {
    // Arrange
    const view = await mount(<WardenStrip status={wardenStatus({ lastSweepAt: SWEPT })} now={NOW} />);
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('Ferret checks');
      expect(text).toContain('Rules only');
      expect(text).toContain('swept 2m ago');
      expect(text).toContain('no Warden flags');
      expect(view.container.querySelector('.text-ok')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should speak of the ferret’s own work, never "no Warden flags", on a ferret’s view', async () => {
    // Arrange: only a ferret's status carries wardenRunning
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, wardenRunning: false })} now={NOW} />,
    );
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('no flags for your work');
      expect(text).not.toContain('no Warden flags');
    } finally {
      await view.unmount();
    }
  });

  it('should refuse to call a daemon that never swept healthy', async () => {
    // Arrange
    const view = await mount(<WardenStrip status={wardenStatus()} />);
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('not swept yet');
      expect(text).toContain('no evidence yet');
    } finally {
      await view.unmount();
    }
  });

  it('should say "no flags waiting", with the green shield, when flags exist but each is being investigated', async () => {
    // Arrange: a flag the Warden is already investigating is nobody the owner has to act on: the number is 0, the flags are not.
    const status = wardenStatus({
      lastSweepAt: SWEPT,
      flags: [wardenFlag({ ferret: 'ms-98', kind: 'sus_thinking' })],
      investigations: [wardenInvestigation({ target: 'ms-98', state: 'running' })],
    });
    const view = await mount(<WardenStrip status={status} now={NOW} />);
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('no flags waiting');
      expect(text).not.toContain('no Warden flags');
      expect(text).not.toContain('Warden item');
      expect(view.container.querySelector('.text-ok')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should count who needs you and name flags as plain chips with the who on hover', async () => {
    // Arrange
    const status = wardenStatus({
      lastSweepAt: SWEPT,
      flags: [wardenFlag({ name: 'ms-98', kind: 'sus_thinking' })],
      actions: [wardenAction({ ferret: 'sess-2', action: 'stop', outcome: 'held' })],
    });
    const view = await mount(<WardenStrip status={status} now={NOW} />);
    try {
      // Act
      const glance = [...view.container.querySelectorAll('span')].find(span => span.getAttribute('title') !== null);

      // Assert
      expect(view.container.textContent).toContain('2 Warden items');
      expect(view.container.textContent).not.toContain('sus_thinking');
      expect(glance?.textContent).toBe('long think');
      expect(glance?.getAttribute('title')).toBe('long think: Ms-98');
    } finally {
      await view.unmount();
    }
  });

  it('should say the Warden is off and that it is investigating, without link styling', async () => {
    // Arrange
    const status = wardenStatus({ config: wardenConfig({ enabled: false }), liveWarden: 'sess-9' });
    const view = await mount(<WardenStrip status={status} now={NOW} />);
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('Off');
      expect(text).toContain('investigating');
      expect(text).not.toContain('warden live');
      expect(view.container.querySelector('.text-accent')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should chip each failover account by health and mark the one in use', async () => {
    // Arrange
    const failover = wardenFailover({
      accounts: [
        wardenAccount({ agent: 'claude-default' }),
        wardenAccount({ agent: 'codex-default', eligible: false, reason: 'at limit' }),
      ],
      lastSelection: { agent: 'claude-default', policy: 'fallback', at: SWEPT, reason: 'first eligible' },
    });
    const view = await mount(<WardenStrip status={wardenStatus({ failover })} now={NOW} />);
    try {
      // Act
      const chips = [...view.container.querySelectorAll('[aria-label="Warden AI logins"] li')];

      // Assert
      expect(chips.map(chip => chip.textContent)).toEqual(['claude-default · in use', 'codex-default']);
      expect(chips[0]?.className).toContain('text-ok');
      expect(chips[1]?.className).toContain('text-warn');
      expect(chips[1]?.getAttribute('title')).toBe('at limit');
    } finally {
      await view.unmount();
    }
  });

  it('should omit the account group when failover reports none, and name an exhaustion', async () => {
    // Arrange
    const failover = wardenFailover({
      exhaustedSince: '2026-07-31T10:00:00.000Z',
      accounts: [wardenAccount({ eligible: false, quota: { authOk: false } })],
    });
    const none = await mount(<WardenStrip status={wardenStatus()} now={NOW} />);
    const exhausted = await mount(<WardenStrip status={wardenStatus({ failover })} now={NOW} />);
    try {
      // Act
      const group = none.container.querySelector('[aria-label="Warden AI logins"]');

      // Assert
      expect(group).toBeNull();
      expect(exhausted.container.textContent).toContain('no warden credentials!');
    } finally {
      await none.unmount();
      await exhausted.unmount();
    }
  });

  it('should hide the decorative separators from assistive tech', async () => {
    // Arrange
    const view = await mount(<WardenStrip status={wardenStatus()} now={NOW} />);
    try {
      // Act
      const separators = [...view.container.querySelectorAll('span')].filter(span => span.textContent === '·');

      // Assert
      expect(separators.length).toBeGreaterThan(0);
      for (const separator of separators) expect(separator.getAttribute('aria-hidden')).toBe('true');
    } finally {
      await view.unmount();
    }
  });
});

describe('WardenStrip open notice line', () => {
  const pressure = {
    id: 'A9',
    title: 'The disk is nearly full',
    why: 'Disk: 97% full.',
    howToResolve: 'Free disk space: delete old worktrees, caches and build output you do not need.',
    since: InstantSchema.parse('2026-07-31T11:00:00.000Z'),
    needsOwner: true,
  };

  it('should say the Warden’s open disk notice on Home, with no Agenda to read it in', async () => {
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, notices: [pressure] })} now={NOW} />,
    );
    try {
      const line = view.container.querySelector('[data-testid="warden-open-notice"]');
      expect(line?.textContent).toBe('The disk is nearly full');
      expect(line?.className).toContain('text-warn');
      expect(view.container.querySelector('svg.text-warn')).not.toBeNull();
      expect(view.container.textContent).toContain('1 Warden item');
      expect(view.container.textContent).not.toContain('no Warden flags');
    } finally {
      await view.unmount();
    }
  });

  it('should count the others, and say nothing once the notice is closed', async () => {
    const more = { ...pressure, id: 'A10', title: 'The machine is low on memory' };
    const two = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, notices: [pressure, more] })} now={NOW} />,
    );
    const none = await mount(<WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, notices: [] })} now={NOW} />);
    try {
      expect(two.container.querySelector('[data-testid="warden-open-notice"]')?.textContent).toBe(
        'The disk is nearly full (+1 more)',
      );
      expect(none.container.querySelector('[data-testid="warden-open-notice"]')).toBeNull();
      expect(none.container.querySelector('.text-ok')).not.toBeNull();
    } finally {
      await two.unmount();
      await none.unmount();
    }
  });
});

describe('WardenStrip open notices that do not need the owner, and notices that were not read', () => {
  const daily = {
    id: 'A1',
    title: 'Warden on Jul 30',
    why: 'w',
    howToResolve: 'Nothing to answer.',
    since: InstantSchema.parse('2026-07-31T11:30:00.000Z'),
    needsOwner: false,
  };
  const disk = {
    id: 'A2',
    title: 'The disk is nearly full',
    why: 'w',
    howToResolve: 'Free disk space.',
    since: InstantSchema.parse('2026-07-31T11:00:00.000Z'),
    needsOwner: true,
  };

  it('should not call a daily line a need: green shield, no Warden flags, no warning sentence', async () => {
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, notices: [daily, { ...daily, id: 'A3' }] })} now={NOW} />,
    );
    try {
      expect(view.container.textContent).toContain('no Warden flags');
      expect(view.container.querySelector('[data-testid="warden-open-notice"]')).toBeNull();
      expect(view.container.querySelector('.text-ok')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should name the disk notice first even when a newer daily line is listed ahead of it', async () => {
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, notices: [daily, disk] })} now={NOW} />,
    );
    try {
      expect(view.container.querySelector('[data-testid="warden-open-notice"]')?.textContent).toBe(disk.title);
      expect(view.container.textContent).toContain('1 Warden item');
    } finally {
      await view.unmount();
    }
  });

  it('should never say no Warden flags, nor show a green shield, when the owner’s notices were not read', async () => {
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, notices: undefined })} now={NOW} />,
    );
    try {
      expect(view.container.textContent).not.toContain('no Warden flags');
      expect(view.container.textContent).toContain('couldn’t read notices');
      expect(view.container.querySelector('.text-ok')).toBeNull();
      expect(view.container.querySelector('svg.text-warn')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should leave a ferret’s view alone: it carries no notices and is not told they were unread', async () => {
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, wardenRunning: false, notices: undefined })} now={NOW} />,
    );
    try {
      expect(view.container.textContent).not.toContain('couldn’t read notices');
      expect(view.container.textContent).toContain('no flags for your work');
    } finally {
      await view.unmount();
    }
  });
});

describe('WardenStrip self-watch line', () => {
  it('should show the daemon’s sentence, as a warning, when Warden’s sweep is stuck', async () => {
    const sentence = 'No Warden sweep has finished for 5 min since 14:00 PST; restart the daemon if it stays.';
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, selfWatch: { state: 'silent', sentence } })} now={NOW} />,
    );
    try {
      const line = view.container.querySelector('[data-testid="warden-self-watch"]');
      expect(line?.textContent).toBe(sentence);
      expect(line?.className).toContain('text-warn');
      expect(view.container.querySelector('svg.text-warn')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should tell a late daemon without a warning colour', async () => {
    const view = await mount(
      <WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, selfWatch: { state: 'overloaded' } })} now={NOW} />,
    );
    try {
      const line = view.container.querySelector('[data-testid="warden-self-watch"]');
      expect(line?.textContent).toContain('late because the daemon is overloaded');
      expect(line?.className).not.toContain('text-warn');
    } finally {
      await view.unmount();
    }
  });

  it('should render as today with no field, or a healthy one', async () => {
    for (const selfWatch of [undefined, { state: 'ok' as const }]) {
      const view = await mount(<WardenStrip status={wardenStatus({ lastSweepAt: SWEPT, selfWatch })} now={NOW} />);
      try {
        expect(view.container.querySelector('[data-testid="warden-self-watch"]')).toBeNull();
        expect(view.container.querySelector('.text-ok')).not.toBeNull();
      } finally {
        await view.unmount();
      }
    }
  });
});
