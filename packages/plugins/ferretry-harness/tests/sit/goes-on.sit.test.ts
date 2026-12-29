import { setDefaultTimeout } from 'bun:test';
import { goesOn, type GoesOnAgent, MADE_UP_KEY } from '../../../runtimes/tests/support/goes-on.ts';

setDefaultTimeout(180_000);

/**
 * FERRETRY'S OWN AGENTS GO ON WHILE FERRETRY RESTARTS (SIT): the shared rows of `goes-on.ts` with the real built-in agent (`fy acp`), both modes.
 * Strict asks a person before a shell command, so its row also holds a question asked while no daemon was there.
 */
const own = (name: 'ferretry-strict' | 'ferretry-free', model: string, asks: boolean): GoesOnAgent => ({
  name,
  asks,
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
goesOn([own('ferretry-strict', MODELS[0], true), own('ferretry-free', MODELS[1], false)], MODELS);
