import { expect, test } from 'bun:test';
import feature from '../../daemon/features/060-stuck-ladder.feature.ts';
import { STUCK_QUESTION, type StuckLook, stuckSnapshot } from '../../daemon/lib/index.ts';

const look: StuckLook = {
  sessionId: 's1',
  assessment: { verdict: 'nudge', quietSeconds: 330, strongQuietSeconds: 330 },
  ledger: {},
  nowMs: Date.parse('2026-12-25T12:00:00.000Z'),
  pane: 'building…',
};

/** The stuck path's guard is built from the settings in effect: the price in `warden.yaml` is what a call is charged at. */
test('the stuck path charges a call at the price the settings in effect name, with or without a token count in the reply', async () => {
  // Arrange
  const sent: { readonly body: string; readonly url: string }[] = [];
  const kernel = {
    secrets: {
      send: async (_name: string, request: { body?: string; url: string }) => {
        sent.push({ body: request.body ?? '', url: request.url });
        return { kind: 'completion', payload: { answers: { [STUCK_QUESTION.id]: { choice: 'no', confidence: 0.9 } } } };
      },
    },
    log: { info: () => undefined, warn: () => undefined },
    redaction: {},
    state: {},
  };
  const late: Record<string, unknown> = {};
  feature.register({ kernel, nowMs: () => look.nowMs, configStore: {}, late } as never);
  const ports = late.stuckPorts as { guard(settings: unknown): { judge(set: unknown): Promise<{ inputTokens: number; costUsd?: number }> } };

  // Act
  const judged = await ports
    .guard({ threshold: 0.7, model: 'jev-priced', usdPerMillionInputTokens: 100 })
    .judge({ snapshot: stuckSnapshot(look), questions: [STUCK_QUESTION] });

  // Assert
  const tokens = Math.ceil((sent[0]?.body.length ?? 0) / 3);
  expect(tokens).toBeGreaterThan(0);
  expect(judged.inputTokens).toBe(tokens);
  expect(judged.costUsd).toBeCloseTo((tokens / 1_000_000) * 100, 12);
  expect(JSON.parse(sent[0]?.body ?? '{}').model).toBe('jev-priced');
});
