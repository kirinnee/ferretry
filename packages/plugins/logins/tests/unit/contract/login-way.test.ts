import { describe, expect, it } from 'bun:test';
import { LOGIN_ACTION_LABEL, loginWayOf } from '../../../contract/login-way.ts';

describe('how a tool gets its login, in one plain line', () => {
  it('says an account sign-in for a tool that takes a subscription, and that a key also works when it does', () => {
    expect(loginWayOf({ accepts: ['anthropic', 'api-key'] })).toEqual({
      words: 'Signs in with your Claude account, or uses an API key',
      action: 'sign-in',
    });
    expect(loginWayOf({ accepts: ['openai'] })).toEqual({
      words: 'Signs in with your ChatGPT account',
      action: 'sign-in',
    });
  });

  it('says a key you add for a tool that takes only keys, proxies or endpoints', () => {
    for (const accepts of [['api-key'], ['api-key', 'proxy', 'endpoint'], ['endpoint']])
      expect(loginWayOf({ accepts })).toEqual({ words: 'Uses an API key you add', action: 'add-key' });
  });

  it('says it signs in on this machine for a tool whose own program holds the sign-in, whatever else it lists', () => {
    expect(loginWayOf({ machine: true, accepts: [] })).toEqual({
      words: 'Signs in on this machine, with its own program',
      action: 'machine',
    });
    expect(loginWayOf({ machine: true, accepts: ['api-key'] }).action).toBe('machine');
  });

  it('is honest, not wrong, for a tool that has not said what it takes', () => {
    expect(loginWayOf({})).toEqual({ words: 'Needs an account', action: 'add-key' });
    expect(loginWayOf({ accepts: [] }).action).toBe('add-key');
  });

  it('names each action once, the same everywhere', () => {
    expect(LOGIN_ACTION_LABEL).toEqual({
      'sign-in': 'Sign in',
      'add-key': 'Add key',
      machine: 'Sign in on this machine',
    });
  });
});

describe('a tool that signs in from the app and takes a key too', () => {
  it('says both, the sign-in first, whichever its ferrets spend now', () => {
    for (const machine of [true, undefined])
      expect(loginWayOf({ machine, ownSignIn: true, accepts: ['api-key'] })).toEqual({
        words: 'Signs in with your own account, or uses an API key',
        action: 'sign-in',
      });
  });
});
