import { describe, expect, it } from 'bun:test';
import type { PluginSwitchAnswer } from '../../../../contract/plugin-switch.ts';
import { PluginsSession, sessionFor } from '../../../../app/plugins/lib/session.ts';
import {
  type Action,
  bannerOf,
  confirmAnswer,
  confirmBody,
  confirmedBody,
  confirmQuestion,
  FRESH,
  HELD_HEAD,
  HELD_REST,
  HELD_SENTENCE,
  needsConfirmOf,
  restartRefusal,
  restartWords,
  step,
  targetOf,
  titleList,
  wayWords,
} from '../../../../app/plugins/lib/switch.ts';

const titles: Record<string, string> = { speaker: 'Speaker', voice: 'Voice', streaming: 'Live replies' };
const titleOf = (id: string): string => titles[id] ?? id;

const answer = (extra: Partial<PluginSwitchAnswer> = {}): PluginSwitchAnswer => ({
  outcome: 'applied',
  to: 'off',
  ids: ['streaming'],
  shown: ['streaming'],
  restartNeeded: true,
  ...extra,
});
const run = (actions: readonly Action[], from = FRESH) => actions.reduce(step, from);

describe('words for lists', () => {
  it('names one, two and three', () => {
    expect(titleList([], titleOf)).toBe('');
    expect(titleList(['voice'], titleOf)).toBe('Voice');
    expect(titleList(['speaker', 'voice'], titleOf)).toBe('Speaker and Voice');
    expect(titleList(['speaker', 'voice', 'x'], titleOf)).toBe('Speaker, Voice and x');
  });
});

describe('the confirm step', () => {
  const body = {
    error: 'Voice is needed by Speaker; turning it off stops them too',
    code: 'plugin_needed_by',
    ids: ['speaker'],
  };
  it('reads a 409 that names what it takes along', () => {
    const confirm = needsConfirmOf('voice', 'off', { status: 409, body });
    expect(confirm).toEqual({ plugin: 'voice', to: 'off', sentence: body.error, ids: ['speaker'] });
    expect(confirmQuestion(confirm as never, titleOf)).toBe('Turn off Voice and Speaker?');
    expect(confirmedBody(confirm as never)).toEqual({ id: 'voice', to: 'off', withDependents: true });
    const on = needsConfirmOf('speaker', 'on', { status: 409, body: { ...body, code: 'plugin_needs_off' } });
    expect(confirmedBody(on as never)).toEqual({ id: 'speaker', to: 'on', withNeeds: true });
  });
  it('leaves every other refusal alone', () => {
    expect(needsConfirmOf('voice', 'off', { status: 400, body })).toBeUndefined();
    expect(needsConfirmOf('voice', 'off', { status: 409, body: { ...body, code: 'config_conflict' } })).toBeUndefined();
    expect(needsConfirmOf('voice', 'off', new Error('x'))).toBeUndefined();
    expect(needsConfirmOf('voice', 'off', null)).toBeUndefined();
  });
});

describe('the words of the confirm step', () => {
  const confirm = (to: 'on' | 'off', ids: string[]) => ({ plugin: 'voice', to, sentence: 'x', ids });
  it('names the same set in the question, the body and the button', () => {
    const off = confirm('off', ['speaker']);
    expect(confirmQuestion(off, titleOf)).toBe('Turn off Voice and Speaker?');
    expect(confirmBody(off, titleOf)).toBe('Voice is needed by Speaker. Turning it off turns Speaker off too.');
    expect(confirmAnswer(off, titleOf)).toBe('Turn off Voice and Speaker');
    const on = confirm('on', ['speaker', 'streaming']);
    expect(confirmBody(on, titleOf)).toBe(
      'Voice needs Speaker and Live replies. Turning it on turns Speaker and Live replies on too.',
    );
    expect(confirmAnswer(on, titleOf)).toBe('Turn on Voice, Speaker and Live replies');
  });
  it('says the whole held sentence, full stop and all', () => {
    expect(HELD_SENTENCE).toBe('Waiting for the owner to confirm. Nothing changes until they do.');
    expect(`${HELD_HEAD}. ${HELD_REST}`).toBe(HELD_SENTENCE);
  });
});

describe('a refused restart', () => {
  it('shows the machine’s own sentence as it is', () => {
    expect(
      restartRefusal({ code: 'daemon_restart_unavailable', message: 'Restart it by hand with `fy daemon restart`.' }),
    ).toBe('Restart it by hand with `fy daemon restart`.');
  });
  it('says how to restart by hand when Updates is off or the route is missing', () => {
    expect(restartRefusal({ code: 'plugin_paused', message: 'Updates is paused' })).toBe(
      'Restart it on the machine: fy daemon restart',
    );
    expect(restartRefusal({ status: 404, message: 'no' })).toBe('Restart it on the machine: fy daemon restart');
  });
  it('otherwise says what the failure said, or that nothing answered', () => {
    expect(restartRefusal({ status: 403, code: 'grant_step_up_required', message: 'Confirm it’s you.' })).toBe(
      'Confirm it’s you.',
    );
    expect(restartRefusal({ code: 'daemon_restart_unavailable', message: ' ' })).toBe('This machine did not answer.');
    expect(restartRefusal(undefined)).toBe('This machine did not answer.');
  });
});

describe('restart to apply', () => {
  it('waits for a restart after a switch the machine has not picked up', () => {
    const state = run([{ kind: 'answered', plugin: 'streaming', answer: answer() }]);
    expect(bannerOf(state)).toEqual({ kind: 'restart', starts: [], stops: ['streaming'] });
    expect(restartWords({ starts: [], stops: ['streaming'] }, titleOf)).toBe('Stops: Live replies.');
    expect(restartWords({ starts: ['speaker'], stops: ['voice'] }, titleOf)).toBe('Starts: Speaker. Stops: Voice.');
    expect(targetOf(state, 'streaming', true)).toBe(false);
    expect(targetOf(state, 'voice', true)).toBe(true);
    expect(wayWords(state, 'streaming', true)).toBe('On now. Turns off after the restart.');
    expect(wayWords(state, 'voice', true)).toBeUndefined();
    expect(
      wayWords(run([{ kind: 'answered', plugin: 'a', answer: answer({ to: 'on', shown: ['a'] }) }]), 'a', false),
    ).toBe('Off now. Turns on after the restart.');
  });

  it('says what starts and what stops in one banner', () => {
    const both = run([
      { kind: 'answered', plugin: 'warden', answer: answer({ to: 'on', ids: ['warden'], shown: ['warden'] }) },
      { kind: 'answered', plugin: 'streaming', answer: answer() },
    ]);
    expect(bannerOf(both)).toEqual({ kind: 'restart', starts: ['warden'], stops: ['streaming'] });
  });

  it('forgets a plugin switched back to what the machine runs', () => {
    const back = run([
      { kind: 'answered', plugin: 'streaming', answer: answer() },
      { kind: 'answered', plugin: 'streaming', answer: answer({ to: 'on', outcome: 'applied', restartNeeded: false }) },
    ]);
    expect(bannerOf(back)).toEqual({ kind: 'none' });
  });

  it('holds a switch the owner must confirm, with what changes, and no restart yet', () => {
    const held = run([
      {
        kind: 'answered',
        plugin: 'streaming',
        answer: answer({ outcome: 'pending', to: 'on', restartNeeded: false, changes: ['turns streaming on'] }),
      },
    ]);
    expect(held.held).toEqual([{ plugin: 'streaming', to: 'on', changes: ['turns streaming on'] }]);
    expect(bannerOf(held)).toEqual({ kind: 'none' });
    const noChanges = run([{ kind: 'answered', plugin: 'a', answer: answer({ outcome: 'pending' }) }]);
    expect(noChanges.held[0]?.changes).toEqual([]);
    // Asking again replaces the held line, and the machine running it clears it.
    const again = run(
      [{ kind: 'answered', plugin: 'streaming', answer: answer({ outcome: 'unchanged', restartNeeded: false }) }],
      held,
    );
    expect(again.held).toEqual([]);
    expect(run([{ kind: 'running', running: new Map([['streaming', true]]) }], held).held).toEqual([]);
    expect(run([{ kind: 'running', running: new Map([['streaming', false]]) }], held).held).toHaveLength(1);
  });

  it('goes restarting, then applied once the machine runs the new set', () => {
    const waiting = run([{ kind: 'answered', plugin: 'streaming', answer: answer() }]);
    const restarting = step(waiting, { kind: 'restarting' });
    expect(bannerOf(restarting)).toEqual({ kind: 'restarting', starts: [], stops: ['streaming'] });
    // Still the old set: nothing changes.
    expect(step(restarting, { kind: 'running', running: new Map([['streaming', true]]) })).toBe(restarting);
    const applied = step(restarting, { kind: 'running', running: new Map([['streaming', false]]) });
    expect(bannerOf(applied)).toEqual({ kind: 'applied' });
    expect(bannerOf(step(applied, { kind: 'dismissed' }))).toEqual({ kind: 'none' });
    // A new switch after "Applied" starts a fresh banner.
    expect(bannerOf(step(applied, { kind: 'answered', plugin: 'a', answer: answer({ shown: ['a'] }) })).kind).toBe(
      'restart',
    );
    // Dismissing when nothing is applied changes nothing.
    expect(step(FRESH, { kind: 'dismissed' })).toEqual(FRESH);
  });

  it('drops the banner when someone restarted by hand, and goes back when a restart is refused', () => {
    const waiting = run([{ kind: 'answered', plugin: 'streaming', answer: answer() }]);
    expect(bannerOf(step(waiting, { kind: 'running', running: new Map([['streaming', false]]) }))).toEqual({
      kind: 'none',
    });
    expect(bannerOf(step(step(waiting, { kind: 'restarting' }), { kind: 'restart-refused' })).kind).toBe('restart');
    // With nothing waiting a read changes nothing worth saying.
    expect(step(FRESH, { kind: 'running', running: new Map() })).toEqual(FRESH);
  });
});

describe('the store', () => {
  it('tells listeners of a change only, and keeps one store per machine', () => {
    const session = new PluginsSession();
    let heard = 0;
    const stop = session.subscribe(() => {
      heard += 1;
    });
    session.dispatch({ kind: 'dismissed' });
    expect(heard).toBe(0);
    session.dispatch({ kind: 'answered', plugin: 'streaming', answer: answer() });
    expect(heard).toBe(1);
    expect(bannerOf(session.get()).kind).toBe('restart');
    stop();
    session.dispatch({ kind: 'restarting' });
    expect(heard).toBe(1);
    expect(sessionFor('m1')).toBe(sessionFor('m1'));
    expect(sessionFor('m1')).not.toBe(sessionFor('m2'));
  });
});
