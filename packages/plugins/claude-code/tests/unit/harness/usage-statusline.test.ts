import { describe, it } from 'bun:test';
import should from 'should';
import { homeText } from '../../../daemon/lib/harness/launch.ts';
import { ownStatusLineCommand, usageStatusLine } from '../../../daemon/lib/harness/statusline.ts';

describe('ownStatusLineCommand', () => {
  it('should read the command of a settings document, and nothing from any other shape', () => {
    should(ownStatusLineCommand({ statusLine: { type: 'command', command: 'my-line' } })).equal('my-line');
    should(ownStatusLineCommand({ statusLine: { command: '  ' } })).equal(undefined);
    should(ownStatusLineCommand({ statusLine: 'my-line' })).equal(undefined);
    should(ownStatusLineCommand(null)).equal(undefined);
    should(ownStatusLineCommand({})).equal(undefined);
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
      usageStatusLine({ fyCommand: '/bin/fy', login: 'claude-main', stamp: '/homes/f1/usage-stamp' }),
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
});
