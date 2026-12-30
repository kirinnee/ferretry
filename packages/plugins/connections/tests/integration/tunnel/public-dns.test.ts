/** The tunnel's name is asked of a public resolver, over the same injected fetch as the other hosted reads. */
import { describe, expect, test } from 'bun:test';
import { PublicDnsCheck } from '../../../daemon/adapters/tunnel/public-dns.ts';

const answering = (body: unknown, status = 200) => {
  const asked: string[] = [];
  const fetcher = async (input: string): Promise<Response> => {
    asked.push(input);
    return new Response(JSON.stringify(body), { status });
  };
  return { fetcher, asked };
};

describe('the public DNS check', () => {
  test('a name with an address record resolves', async () => {
    const world = answering({ Status: 0, Answer: [{ type: 1, data: '192.0.2.1' }] });
    expect(await new PublicDnsCheck(world.fetcher).resolves('quiet-otter.tunnels.example')).toBe(true);
    expect(world.asked[0]).toContain('name=quiet-otter.tunnels.example');
  });

  test('a name nobody knows yet (status 3, no answer) does not resolve', async () => {
    const world = answering({ Status: 3 });
    expect(await new PublicDnsCheck(world.fetcher).resolves('quiet-otter.tunnels.example')).toBe(false);
  });

  test('a known name with an empty answer does not resolve', async () => {
    const world = answering({ Status: 0, Answer: [] });
    expect(await new PublicDnsCheck(world.fetcher).resolves('quiet-otter.tunnels.example')).toBe(false);
  });

  test('a resolver that answers an error or cannot be reached answers false and never throws', async () => {
    expect(await new PublicDnsCheck(answering({}, 503).fetcher).resolves('a.example')).toBe(false);
    const down = async (): Promise<Response> => {
      throw new Error('invented');
    };
    expect(await new PublicDnsCheck(down).resolves('a.example')).toBe(false);
  });
});
