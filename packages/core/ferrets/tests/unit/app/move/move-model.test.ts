import { describe, expect, it } from 'bun:test';
import { moveCallFailure } from '../../../../app/features/move/call-failure.ts';
import {
  contextWindowForModel,
  moveCardOf,
  moveContextDecision,
  moveFailure,
  moveHasRuntimeChange,
  moveModelSuggestions,
  moveTarget,
  modelFromDowngradeError,
  oneMillionVariant,
  shortCommand,
  spokenAge,
  withoutOneMillionVariant,
} from '../../../../app/features/move/move-model.ts';

/** A refused call as the page reads it: status, code, sentence and (when the client carries it) the body. */
const refused = (message: string, code?: string, body?: unknown) =>
  moveCallFailure({
    message,
    status: 409,
    ...(code === undefined ? {} : { code }),
    ...(body === undefined ? {} : { body }),
  });

describe('move model selection', () => {
  it('uses the daemon model suffix rule for context windows and variants', () => {
    expect(contextWindowForModel('claude-opus-5')).toBeUndefined(); // a name with no [1m] states NO window
    expect(contextWindowForModel(' CLAUDE-OPUS-5[1M] ')).toBe(1_000_000);
    expect(contextWindowForModel('')).toBeUndefined();
    expect(oneMillionVariant(' claude-opus-5 ')).toBe('claude-opus-5[1m]');
    expect(oneMillionVariant('claude-opus-5[1M]')).toBe('claude-opus-5[1M]');
    expect(oneMillionVariant('')).toBe('');
    expect(withoutOneMillionVariant(' claude-opus-5[1m] ')).toBe('claude-opus-5');
  });

  it('offers stable, de-duplicated suggestions around the current model', () => {
    expect(moveModelSuggestions('claude-opus-5')).toEqual(['claude-opus-5', 'claude-opus-5[1m]']);
    expect(moveModelSuggestions(' claude-opus-5[1m] ')).toEqual(['claude-opus-5[1m]', 'claude-opus-5']);
    expect(moveModelSuggestions('')).toEqual([]);
  });

  it('normalises a target and refuses to invent one from a blank account', () => {
    expect(moveTarget('  codex-auto-acorn  ', '  gpt-5.6-terra  ')).toEqual({
      agent: 'codex-auto-acorn',
      model: 'gpt-5.6-terra',
      allowContextDowngrade: false,
    });
    expect(moveTarget('codex-auto-acorn', ' ', true)).toEqual({
      agent: 'codex-auto-acorn',
      allowContextDowngrade: true,
    });
    expect(moveTarget(' ', 'gpt-5.6-terra')).toBeNull();
  });

  it('detects a static downgrade and a conversation that cannot fit, while tolerating unknown defaults', () => {
    expect(
      moveContextDecision({ currentModel: 'claude-opus-5[1m]', contextTokens: 260_000, targetModel: 'claude-opus-5' }),
    ).toEqual({
      currentWindow: 1_000_000,
      isDowngrade: false,
      conversationTooLarge: false,
      windowUnknown: true,
    });
    expect(
      moveContextDecision({ currentModel: 'claude-opus-5', contextTokens: 260_000, targetModel: 'claude-opus-5[1m]' }),
    ).toEqual({
      targetWindow: 1_000_000,
      isDowngrade: false,
      conversationTooLarge: false,
      windowUnknown: true,
    });
    expect(
      moveContextDecision({ currentModel: 'unknown', currentWindow: 400_000, contextTokens: 20_000, targetModel: '' }),
    ).toEqual({ currentWindow: 400_000, isDowngrade: false, conversationTooLarge: false, windowUnknown: false });
    // The same model named again keeps its window: nothing is unknown about a model that does not change.
    expect(moveContextDecision({ currentModel: 'claude-opus-5', targetModel: ' claude-opus-5 ' }).windowUnknown).toBe(
      false,
    );
    // The ferret summary carries no token count: the downgrade is judged from the names, the size by the daemon.
    // Both sides state a window only through [1m]; a downgrade is judged only where both are stated.
    expect(moveContextDecision({ currentModel: 'a[1m]', currentWindow: 1_000_000, targetModel: 'b[1m]' })).toEqual({
      currentWindow: 1_000_000,
      targetWindow: 1_000_000,
      isDowngrade: false,
      conversationTooLarge: false,
      windowUnknown: false,
    });
    expect(moveContextDecision({ currentModel: 'a', currentWindow: 2_000_000, targetModel: 'b[1m]' }).isDowngrade).toBe(
      true,
    );
  });

  it('requires an actual account or model change', () => {
    expect(moveHasRuntimeChange('codex-auto-loge', 'gpt-5.6-sol', null)).toBe(false);
    expect(moveHasRuntimeChange('codex-auto-loge', 'gpt-5.6-sol', moveTarget('codex-auto-loge', 'gpt-5.6-sol'))).toBe(
      false,
    );
    // No model asked for, none set: the same account's default is the same runtime.
    expect(moveHasRuntimeChange('codex-auto-loge', '', moveTarget('codex-auto-loge', ''))).toBe(false);
    // No model asked for but one is pinned: asking for the account's default is a real change.
    expect(moveHasRuntimeChange('codex-auto-loge', 'gpt-5.6-sol', moveTarget('codex-auto-loge', ''))).toBe(true);
    expect(moveHasRuntimeChange('codex-auto-loge', 'gpt-5.6-sol', moveTarget('codex-auto-acorn', ''))).toBe(true);
    expect(moveHasRuntimeChange('codex-auto-loge', 'gpt-5.6-sol', moveTarget('codex-auto-loge', 'gpt-5.6-terra'))).toBe(
      true,
    );
  });
});

describe('move refusal classification', () => {
  it('extracts a larger model from both hinted and served downgrade messages', () => {
    expect(modelFromDowngradeError('refusing; use --model claude-opus-5[1m] instead')).toBe('claude-opus-5[1m]');
    expect(
      modelFromDowngradeError(
        'codex-auto-acorn serves gpt-5.6-terra with a 200,000-token window and this session uses more',
      ),
    ).toBe('gpt-5.6-terra[1m]');
    expect(modelFromDowngradeError('no model hint')).toBeNull();
  });

  it.each([
    ['context_downgrade_refused', 'context-downgrade'],
    ['move_refused', 'preflight-refused'],
    ['conversation_unresumable', 'conversation-unresumable'],
    ['unknown_agent', 'unknown-agent'],
    ['agent_unavailable', 'unavailable'],
    ['harness_mismatch', 'wrong-harness'],
    ['unservable_model', 'unservable-model'],
    ['session_unusable', 'unusable'],
    ['not-found', 'not-found'],
    ['invalid_session_id', 'invalid'],
    ['session_move_failed', 'failed'],
    ['unexpected_code', 'other'],
  ] as const)('maps daemon code %s to %s', (code, kind) => {
    const failure = moveFailure(refused(`failure for ${code}`, code));

    expect(failure.kind).toBe(kind);
    expect(failure.code).toBe(code);
    expect(failure.title).not.toBe('');
    expect(failure.guidance).not.toBe('');
  });

  it('keeps an extracted downgrade suggestion and leaves generic failures untyped', () => {
    expect(
      moveFailure(
        refused('codex-auto-acorn serves gpt-5.6-terra with a 200000-token window', 'context_downgrade_refused'),
      ).suggestedModel,
    ).toBe('gpt-5.6-terra[1m]');
    const generic = moveFailure(moveCallFailure(new Error('network gone')));
    expect(generic).toMatchObject({ kind: 'other', message: 'network gone' });
    expect(generic.code).toBeUndefined();
    expect(moveFailure(moveCallFailure('socket closed'))).toMatchObject({ kind: 'other', message: 'socket closed' });
  });
});

describe('a refused downgrade, in plain words', () => {
  it('replaces the daemon’s sentence, which names an API field, with the two windows', () => {
    const failure = moveFailure(
      refused(
        'claude-default serves claude-opus-5-5 with a 200000-token window and this session is running in 1000000. Send allowContextDowngrade to accept that.',
        'context_downgrade_refused',
      ),
    );
    expect(failure.kind).toBe('context-downgrade');
    expect(failure.message).toBe(
      'Moving would give this conversation a smaller window — 200,000 tokens instead of 1,000,000 — so part of it would be cut off.',
    );
    expect(failure.suggestedModel).toBe('claude-opus-5-5[1m]');
    expect(failure.title).toBe('The daemon refused a smaller context window');
  });

  it('says the window cannot be read, not that it is smaller, when the daemon sent no numbers', () => {
    const failure = moveFailure(
      refused(
        "the target's window is unknown for my-model and this ferret is running in 1000000, so part of this conversation might be cut off.",
        'context_downgrade_refused',
      ),
    );
    expect(failure.kind).toBe('context-downgrade');
    expect(failure.title).toBe('The daemon couldn’t read the new context window');
    expect(failure.message).toBe(
      "The new model's window can't be read, so it might be smaller; part of this conversation could be cut off.",
    );
  });
});

describe('the card of a refused move', () => {
  const plain = (label: string, age = '48s') => ({
    kind: 'process' as const,
    verdict: 're_armable' as const,
    title: `${label} — a command the agent is running; it stops when the ferret moves.`,
    age,
    blocks: true,
    backgroundJob: true as const,
    pid: 5100,
  });
  const inventory = (items: readonly object[]) => ({
    status: 'working',
    turn: 3,
    blockedBy: 'unknown' as const,
    items,
    restartsWithCli: 1,
  });
  const card = (items: readonly object[]) => moveCardOf(inventory(items) as never);

  it('reads the inventory off a typed refusal', () => {
    const body = { error: 'refused', code: 'move_refused', inflight: inventory([plain('nix develop')]) };
    const failure = moveFailure(refused('refused', 'move_refused', body));

    expect(failure.kind).toBe('preflight-refused');
    expect(moveCardOf(failure.inflight).commands.map(command => command.label)).toEqual(['nix develop']);
  });

  it('gives a command its short form, its spoken age and the whole command for Details', () => {
    const [command] = card([plain('/usr/bin/git clone https://example.test/repo.git', '3m')]).commands;

    expect(command).toEqual({
      label: 'git clone',
      age: '3 min',
      fate: 'ends',
      whole: '/usr/bin/git clone https://example.test/repo.git',
    });
  });

  it('names a real fy job "job <name>" and says it goes on; nothing else is called a job', () => {
    const kept = {
      kind: 'process' as const,
      verdict: 'safe_to_kill' as const,
      title: 'attachment to job build (kept; re-attach after the move)',
      detail: 'fy job attach j-7',
      age: '12s',
      blocks: false,
    };
    const cards = card([plain('git clone https://example.test/x.git'), kept]);

    expect(cards.commands.map(command => [command.label, command.fate])).toEqual([
      ['git clone', 'ends'],
      ['job build', 'goes-on'],
    ]);
    expect(cards.ending).toBe(1);
  });

  it('shows three and counts the rest; leaves the turn and an unreadable note out of the lines', () => {
    const turn = { kind: 'turn' as const, verdict: 're_armable' as const, title: 'mid-turn', blocks: false };
    const blind = { kind: 'unreadable' as const, verdict: 'unknown' as const, title: 'ps failed', blocks: true };
    const cards = card([blind, turn, ...['a', 'b', 'c', 'd'].map(name => plain(`${name} run`))]);

    expect(cards.commands).toHaveLength(4);
    expect(cards.shown.map(command => command.label)).toEqual(['a run', 'b run', 'c run']);
    expect(cards.hidden).toBe(1);
    expect(cards.unreadable).toBe(false);
  });

  it('is "unreadable" when the client carried no inventory or it names no command', () => {
    expect(moveCardOf(undefined).unreadable).toBe(true);
    expect(card([]).unreadable).toBe(true);
  });

  it('keeps a bare program name and drops a flag, a path or a URL as a second word', () => {
    expect(shortCommand('bash /tmp/run.sh')).toBe('bash');
    expect(shortCommand('rg -n thing src')).toBe('rg');
    expect(shortCommand('bun test')).toBe('bun test');
    expect(shortCommand('/nix/store/abc-bash/bin/bash')).toBe('bash');
    expect(spokenAge('48s')).toBe('48 s');
    expect(spokenAge('2h')).toBe('2 h');
    expect(spokenAge('?')).toBe('?');
    expect(spokenAge(undefined)).toBeUndefined();
  });
});
