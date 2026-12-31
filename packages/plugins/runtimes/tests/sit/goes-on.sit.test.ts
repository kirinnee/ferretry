import { setDefaultTimeout } from 'bun:test';
import { goesOn, type GoesOnAgent, MADE_UP_KEY } from '../support/goes-on.ts';

setDefaultTimeout(180_000);

/**
 * FERRETRY'S OWN AGENTS GO ON WHILE FERRETRY RESTARTS (SIT): the shared rows of `goes-on.ts` with the real built-in agent (`fy acp`), both modes.
 * Neither mode asks a person before a shell command with nothing written (both start on "allow once"), so no row here waits for a card.
 * The written `permissions: ask` that still asks is held by the unit row "the owner's config decides whether a person is asked" in
 * `ferretry-harness/tests/unit/harness.test.ts`; the question asked while no daemon was there is held by no real agent for now.
 */
const own = (name: 'ferretry-strict' | 'ferretry-free', model: string, asks: boolean): GoesOnAgent => ({
  name,
  asks,
  ...(asks ? { longCommands: true as const } : {}),
  login: place =>
    [
      'harness: claude-code',
      'store: environment',
      'preset: custom-gateway',
      'claude:',
      '  env:',
      `    ANTHROPIC_BASE_URL: ${place.model}`,
      `    ANTHROPIC_AUTH_TOKEN: \${secret:${MADE_UP_KEY}}`,
      '    ANTHROPIC_API_KEY: ""',
      `    ANTHROPIC_MODEL: ${model}`,
      '',
    ].join('\n'),
});
const MODELS = ['claude-haiku-4-5', 'claude-opus-4-5'] as const;
goesOn([own('ferretry-strict', MODELS[0], false), own('ferretry-free', MODELS[1], false)], MODELS);
