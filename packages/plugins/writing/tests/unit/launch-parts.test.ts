import { describe, expect, test } from 'bun:test';
import { writingParts } from '../../daemon/launch-parts.ts';

describe('what Writing adds to a launch', () => {
  test('one instruction, the prompt as it reads at that launch', async () => {
    let prompt = 'Be brief.';
    const source = writingParts(() => prompt, 'fy');
    const first = await source.parts({ ferret: 'a', name: 'a' } as never);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ kind: 'instruction', id: 'writing-prompt' });
    expect((first[0] as { text: string }).text).toContain('Be brief.');
    prompt = 'Be briefer.';
    expect(((await source.parts({ ferret: 'b', name: 'b' } as never))[0] as { text: string }).text).toContain(
      'Be briefer.',
    );
  });
});
