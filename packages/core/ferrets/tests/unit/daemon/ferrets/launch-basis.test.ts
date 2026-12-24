import { describe, expect, test } from 'bun:test';
import { outdatedReasons, type LaunchBasis } from '../../../../daemon/lib/ferrets/launch-basis.ts';

/**
 * WHEN A FERRET IS "OUTDATED" (docs/launch-settings.md, "Restart only when it is needed"). Owner: "what's the restart for?
 * restart should only be if we truly need to, like the underlying harness upgrade". A ferret is marked only for a change a
 * restart alone applies: the harness it runs was upgraded, or a launch setting the PERSON changed. Never for the words of
 * Ferretry's own instructions (a Ferretry build rewording its prompt marked every ferret at once).
 */

const launched: LaunchBasis = { harnessVersion: '2.1.4', runtime: 'work', login: 'main', model: 'opus' };
const same = (over: Partial<LaunchBasis> = {}): LaunchBasis => ({ ...launched, ...over });
const names = { harness: 'Claude Code' };

describe('what marks a ferret', () => {
  test('nothing changed: no reason, however the instructions read now', () => {
    // There is no input for instruction words at all: a reworded prompt cannot reach the answer.
    expect(outdatedReasons(launched, same(), [], names)).toEqual([]);
  });

  test('the harness was upgraded since this launch: marked, in words that name the versions', () => {
    const reasons = outdatedReasons(launched, same({ harnessVersion: '2.1.9' }), [], names);
    expect(reasons.map(reason => reason.kind)).toEqual(['harness']);
    expect(reasons[0]?.words).toBe('Claude Code was upgraded (2.1.4 → 2.1.9)');
  });

  test('the person changed the model: marked, in words that name it', () => {
    const reasons = outdatedReasons(launched, same({ model: 'sonnet' }), [], names);
    expect(reasons).toEqual([{ kind: 'model', words: 'model changed to sonnet' }]);
  });

  test('the person moved the ferret to another runtime or login: marked', () => {
    expect(outdatedReasons(launched, same({ runtime: 'play' }), [], names)).toEqual([
      { kind: 'runtime', words: 'runtime changed to play' },
    ]);
    expect(outdatedReasons(launched, same({ login: 'spare' }), [], names)).toEqual([
      { kind: 'login', words: 'login changed to spare' },
    ]);
  });

  test('the key of its login changed: marked, in words that name the login; with no login there is nothing to name', () => {
    expect(outdatedReasons(launched, same(), [], names, true)).toEqual([
      { kind: 'login', words: 'the key of main changed' },
    ]);
    expect(outdatedReasons(launched, { model: 'opus' }, [], names, true)).toEqual([]);
  });

  test('settings the person edits mark it; the fixed layer (Ferretry’s own tools and words) never does', () => {
    expect(outdatedReasons(launched, same(), ['fixed-layer'], names)).toEqual([]);
    expect(outdatedReasons(launched, same(), ['permission-mode', 'fixed-layer', 'hooks'], names)).toEqual([
      { kind: 'settings', words: 'launch settings changed (permission mode, hooks)' },
    ]);
  });

  test('several reasons are all said, harness first', () => {
    const reasons = outdatedReasons(launched, same({ harnessVersion: '2.2.0', model: 'haiku' }), [], names);
    expect(reasons.map(reason => reason.kind)).toEqual(['harness', 'model']);
  });
});

describe('fail safe: no proof, no mark', () => {
  test('a ferret that recorded nothing is never outdated', () => {
    expect(outdatedReasons(undefined, same({ harnessVersion: '9.9.9', model: 'x' }), ['settings'], names)).toEqual([]);
  });

  test('a fact the launch or the machine could not read is never compared', () => {
    expect(outdatedReasons({ model: 'opus' }, same({ harnessVersion: '3.0.0' }), [], names)).toEqual([]);
    expect(outdatedReasons(launched, { runtime: 'work', login: 'main', model: 'opus' }, [], names)).toEqual([]);
  });

  test('a model the launch never pinned is not "changed" by a pin that the harness reports later', () => {
    expect(outdatedReasons({ harnessVersion: '2.1.4' }, same({ model: 'opus' }), [], names)).toEqual([]);
  });
});
