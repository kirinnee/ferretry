import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

describe('warden manifest', () => {
  test('declares the eighteen warden routes; a warden may read but never run, configure, name the Jev key, leave or teach a screen', () => {
    const routes = manifest.actions.routes;
    expect(routes).toHaveLength(18);
    for (const route of routes) {
      // The owner's two dialog routes read screen titles and rows, so even the read is the owner's (operator, person).
      const reads =
        route.method === 'GET' &&
        route.path !== '/v1/warden/config' &&
        route.path !== '/v1/warden/command-refusals' &&
        route.path !== '/v1/warden/stops' &&
        route.path !== '/v1/warden/setup-answer' &&
        !route.path.startsWith('/v1/warden/dialog/');
      // The list of open stops is the owner's (a person); the ack is the one act a ferret may do, from its own login, for the stop it was asked.
      const authenticated = reads || route.path === '/v1/warden/stops/ack';
      expect(route.minimum).toBe(authenticated ? 'authenticated' : 'operator');
    }
  });
  test('the owner’s own acts are person routes', () => {
    const person = manifest.actions.routes.filter(route => route.caller === 'person').map(route => route.path);
    expect(person.sort()).toEqual([
      '/v1/warden/command-overrule',
      '/v1/warden/command-refusals',
      '/v1/warden/config',
      '/v1/warden/dialog/learn',
      '/v1/warden/dialog/rules',
      '/v1/warden/investigate',
      '/v1/warden/jev-key',
      '/v1/warden/leave',
      '/v1/warden/setup-answer',
      '/v1/warden/setup-answer',
      '/v1/warden/stops',
    ]);
  });
  test('every body that can carry pane text is declared guarded', () => {
    const guarded = manifest.actions.routes.filter(route => route.guard === 'secrets').map(route => route.path);
    expect(guarded.sort()).toEqual([
      '/v1/warden/agenda',
      '/v1/warden/command-refusals',
      '/v1/warden/dialog/learn',
      '/v1/warden/report',
      '/v1/warden/run',
      '/v1/warden/status',
      '/v1/warden/stops',
      '/v1/warden/stops/ack',
      '/v1/warden/verdicts',
    ]);
  });
  test('it takes ferret.changed, ferret.signal, ferret.stop_intent and turn.ended, needs ferrets, conversation and asks, may use Usage, Logins, Accounts, Board, Projects, Pulls, Terminals, Browsers, Runtimes, Voice, MCP and Gate (the app half reads its grants)', () => {
    expect(manifest.hooks.takes.map(take => take.hook.name)).toEqual([
      'auto-resume.decide',
      'ferret.changed',
      'ferret.signal',
      'ferret.stop_intent',
      'turn.ended',
    ]);
    expect(Object.keys(manifest.needs).sort()).toEqual(['asks', 'conversation', 'ferrets']);
    expect(Object.keys(manifest.uses)).toEqual([
      'usage',
      'logins',
      'loginChanges',
      'accounts',
      'board',
      'projects',
      'pulls',
      'terminals',
      'browsers',
      'runtimes',
      'voice',
      'mcp',
      'gate',
      'vault',
      'tidy',
    ]);
  });
  test('state files are format 1 and the blessings file fails narrower, not closed', () => {
    expect(manifest.data.state.every(file => file.format === 1)).toBe(true);
    expect(manifest.data.state.find(file => file.name === 'remembered')?.onDamaged).toEqual({
      narrower: 'reads as no blessings: the warden judges every ferret again',
    });
  });
  test('a damaged episode key stops only the command prompts: its file fails narrower, never the whole Warden', () => {
    const key = manifest.data.state.find(file => file.name === 'episode-key');
    expect(key?.onDamaged).not.toBe('subsystem');
    expect(key?.onDamaged).toHaveProperty('narrower');
  });
});
