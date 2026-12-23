import { describe, expect, it } from 'bun:test';
import { madeByFerretry, notChosen } from '../../../app/lib/chosen-runtimes.ts';
import { loginView, runtimeView } from './support/picker.ts';

/** A runtime on a login, by names a person would not read: the point is who made it. */
const on = (name: string, login: string, harness = 'claude-code') =>
  runtimeView({ wrapper: name, harness, credential: { id: login, store: 'environment', status: 'ready' } } as never);

/** A login with the runtimes Ferretry made from it by itself. */
const login = (id: string, derived?: readonly string[]) =>
  loginView(id, 'ready', { ...(derived === undefined ? {} : { usedByDerived: derived }) });

describe('madeByFerretry: the runtimes nobody set up', () => {
  it('is every runtime a login says Ferretry made from it', () => {
    expect(madeByFerretry([login('a', ['claude-a', 'codex-a']), login('b', ['claude-b'])])).toEqual(
      new Set(['claude-a', 'codex-a', 'claude-b']),
    );
  });

  it('is empty when no login says so, or there are no logins', () => {
    expect(madeByFerretry([login('a'), login('b', [])]).size).toBe(0);
    expect(madeByFerretry([]).size).toBe(0);
  });
});

describe('notChosen: a made runtime beside one the person set up is noise', () => {
  it('hides the runtime Ferretry made when the same login has one the person set up', () => {
    // A GLM key: Ferretry made Claude Code for it, and the person set up Ferretry's own tool on it.
    const made = on('claude-glm', 'glm');
    const own = on('ferretry-glm', 'glm', 'ferretry-strict');
    expect(notChosen([made, own], [login('glm', ['claude-glm'])])).toEqual(new Set(['claude-glm']));
  });

  it('OWNER CASE: one GLM key set up on Ferretry’s own tool shows only that tool; Claude Code is not offered', () => {
    const runtimes = [on('claude-glm', 'glm'), on('ferretry-glm', 'glm', 'ferretry-strict')];
    const hidden = notChosen(runtimes, [login('glm', ['claude-glm'])]);
    expect(runtimes.filter(runtime => !hidden.has(runtime.name)).map(runtime => runtime.name)).toEqual([
      'ferretry-glm',
    ]);
  });

  it('keeps a made runtime that is the login’s only one: it is a help while there is no other', () => {
    expect(notChosen([on('claude-glm', 'glm')], [login('glm', ['claude-glm'])]).size).toBe(0);
  });

  it('keeps every made runtime of a login none of whose runtimes the person set up', () => {
    const runtimes = [on('claude-glm', 'glm'), on('codex-glm', 'glm', 'codex')];
    expect(notChosen(runtimes, [login('glm', ['claude-glm', 'codex-glm'])]).size).toBe(0);
  });

  it('keeps a made runtime that was saved as the default: somebody chose that one', () => {
    const runtimes = [on('claude-glm', 'glm'), on('ferretry-glm', 'glm', 'ferretry-strict')];
    const logins = [login('glm', ['claude-glm'])];
    expect(notChosen(runtimes, logins, 'claude-glm').size).toBe(0);
    expect(notChosen(runtimes, logins, 'ferretry-glm')).toEqual(new Set(['claude-glm']));
    expect(notChosen(runtimes, logins, null)).toEqual(new Set(['claude-glm']));
  });

  it('judges each login on its own: what one login set up does not hide what another made', () => {
    const runtimes = [
      on('claude-a', 'a'),
      on('ferretry-a', 'a', 'ferretry-strict'),
      on('claude-b', 'b'),
      on('ferretry-c', 'c', 'ferretry-strict'),
    ];
    expect(notChosen(runtimes, [login('a', ['claude-a']), login('b', ['claude-b']), login('c')])).toEqual(
      new Set(['claude-a']),
    );
  });

  it('hides nothing a login does not say it made, whatever the name looks like', () => {
    const runtimes = [on('claude-glm', 'glm'), on('ferretry-glm', 'glm', 'ferretry-strict')];
    expect(notChosen(runtimes, [login('glm')]).size).toBe(0);
    expect(notChosen(runtimes, []).size).toBe(0);
  });
});
