import { describe, it } from 'bun:test';
import should from 'should';
import { homeText } from '../../../daemon/lib/harness/launch.ts';
import { ownStatusLine, usageStatusLine } from '../../../daemon/lib/harness/statusline.ts';

describe('ownStatusLine', () => {
  it('should read the command of a settings document, and nothing from any other shape', () => {
    should(ownStatusLine({ statusLine: { type: 'command', command: 'my-line', padding: 2 } })).eql({
      command: 'my-line',
      extra: { padding: 2 },
    });
    should(ownStatusLine({ statusLine: { command: '  ' } })).equal(undefined);
    should(ownStatusLine({ statusLine: 'my-line' })).equal(undefined);
    should(ownStatusLine(null)).equal(undefined);
    should(ownStatusLine({})).equal(undefined);
  });
});

describe('the overlay of a launch', () => {
  const base = {
    folder: '/work',
    permissionMode: 'auto' as const,
    instructions: [],
    parts: [],
    settings: new Map(),
    hooks: new Map(),
    fyCommand: '/bin/fy',
  };
  const overlayOf = (extra: Record<string, unknown>): Record<string, unknown> =>
    JSON.parse(homeText({ ...base, ...extra } as never).overlay) as Record<string, unknown>;

  it("should carry the status line of the login the launch is on, stamped in the ferret's own home", () => {
    const overlay = overlayOf({ login: 'claude-main', home: '/homes/f1' });

    should(overlay.statusLine).eql(
      usageStatusLine({ fyCommand: '/bin/fy', login: 'claude-main', stamp: '/homes/f1/usage-stamp-claude-main' }),
    );
  });

  it('should carry none without a login or without a home', () => {
    should(overlayOf({ home: '/homes/f1' }).statusLine).equal(undefined);
    should(overlayOf({ login: 'claude-main' }).statusLine).equal(undefined);
    should(overlayOf({ login: '', home: '/homes/f1' }).statusLine).equal(undefined);
  });

  it("should chain the person's own status line from their settings, and never write it into the settings file", () => {
    const settings = new Map([['mine', { settings: { statusLine: { type: 'command', command: 'my-line' } } }]]);
    const text = homeText({ ...base, settings, login: 'claude-main', home: '/homes/f1' } as never);

    should((JSON.parse(text.overlay) as { statusLine: { command: string } }).statusLine.command).containEql(
      "--then 'my-line'",
    );
    should((JSON.parse(text.settings) as { statusLine: unknown }).statusLine).eql({
      type: 'command',
      command: 'my-line',
    });
  });

  it("should carry the other keys of the person's own status line (padding, refresh interval) so it looks the same", () => {
    const settings = new Map([
      ['mine', { settings: { statusLine: { type: 'command', command: 'my-line', padding: 1, refreshInterval: 5 } } }],
    ]);
    const overlay = JSON.parse(
      homeText({ ...base, settings, login: 'claude-main', home: '/homes/f1' } as never).overlay,
    ) as {
      statusLine: Record<string, unknown>;
    };

    should(overlay.statusLine.padding).equal(1);
    should(overlay.statusLine.refreshInterval).equal(5);
    should(overlay.statusLine.type).equal('command');
  });
});
