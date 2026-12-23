import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fillPrompt, IMAGE_PART } from '../../../agent/modes/free/lib/prompt.ts';
import { bashFunctionSpec, bashToolSpec } from '../../../agent/modes/free/lib/bash-spec.ts';
import { upstreamBashSpec, upstreamFile, upstreamPresent } from '../../support/free/upstream.ts';
import { FREE_PROMPT } from '../../../agent/modes/free/index.ts';

const PINNED_PROMPT_SHA256 = 'aea7a9a804c2c1fa32fc42b90b36dd4cc49cc320afddf1f8ea624766e010802c';
const here = (rel: string): string => new URL(rel, import.meta.url).pathname;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('prompt.md is the pinned Freehand prompt, verbatim', () => {
  test('its bytes are the ones at microsoft/FreeHand@ca0f28c', () => {
    expect(sha(readFileSync(here('../../../agent/modes/free/prompt.md'), 'utf8'))).toBe(PINNED_PROMPT_SHA256);
  });

  test('the compiled-in text is the file', () => {
    expect(FREE_PROMPT).toBe(readFileSync(here('../../../agent/modes/free/prompt.md'), 'utf8'));
  });

  test.skipIf(!upstreamPresent())('and equals the checkout of upstream, byte for byte', () => {
    expect(FREE_PROMPT).toBe(upstreamFile('prompt.md'));
  });

  test('it still carries both placeholders and the 202 words', () => {
    expect(FREE_PROMPT).toContain('{transcript_path}');
    expect(FREE_PROMPT).toContain('{image_part}');
    expect(FREE_PROMPT.split(/\s+/).filter(Boolean).length).toBe(202);
  });
});

describe('the placeholders are filled', () => {
  test('{image_part} names the contract image part, and {transcript_path} the file', () => {
    const filled = fillPrompt(FREE_PROMPT, '/home/s/sessions/a/transcript.json');
    expect(filled).toContain(`add it as ${IMAGE_PART} to /home/s/sessions/a/transcript.json;`);
    expect(filled).toContain('Your editable context is stored in /home/s/sessions/a/transcript.json.');
    expect(filled).not.toContain('{image_part}');
    expect(filled).not.toContain('{transcript_path}');
  });

  test('the image part it names is the shape of the contract: type, mediaType, data', () => {
    expect(IMAGE_PART).toContain('"type": "image"');
    expect(IMAGE_PART).toContain('"mediaType"');
    expect(IMAGE_PART).toContain('"data"');
  });

  test('a path with a dollar sign is not read as a replacement pattern', () => {
    expect(fillPrompt('{transcript_path}', "/x/$&/'$1/t.json")).toBe("/x/$&/'$1/t.json");
  });
});

describe('the bash tool schema is the pinned one', () => {
  const golden = JSON.parse(readFileSync(here('../../fixtures/free/bash-tool.root.json'), 'utf8')) as unknown;

  // One word differs from upstream on purpose: ours is not a login shell (`bash-runner.ts`), and the model is told what is true.
  const asUpstream = (spec: unknown): unknown => JSON.parse(JSON.stringify(spec).replace('(bash -c)', '(bash -lc)'));

  test('matches the committed golden (upstream tool_specs("root")) but for the login shell', () => {
    expect(JSON.stringify(bashFunctionSpec('root'))).toContain('(bash -c)');
    expect(asUpstream(bashFunctionSpec('root'))).toEqual(golden as never);
  });

  test.skipIf(!upstreamPresent())('and the golden is what upstream builds', () => {
    expect(golden).toEqual(upstreamBashSpec('root') as never);
    expect(asUpstream(bashFunctionSpec('root'))).toEqual(upstreamBashSpec('root') as never);
  });

  test('description is required, command is required, nothing else is allowed', () => {
    const spec = bashToolSpec('kirin');
    expect(spec.input.required).toEqual(['command', 'description']);
    expect(spec.input.additionalProperties).toBe(false);
    expect(spec.description).toContain('as kirin in the workdir');
    expect(spec.kind).toBe('execute');
  });
});
