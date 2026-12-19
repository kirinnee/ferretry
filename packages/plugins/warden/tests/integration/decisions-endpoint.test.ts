/**
 * E13: the decision port over the REAL kernel secret sender and a fake endpoint. The key is placed by the kernel only once the
 * owner's `warden.yaml` names it (`jev.key`) AND turns the port on (`decisionApi.enabled`), only toward a host the Warden's manifest names, and never appears in
 * what the caller gets back or in the logs.
 */
import { describe, expect, test } from 'bun:test';
import type { ConfigPort, SecretsPort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  type DecisionRequest,
  WARDEN_CONFIG,
  WARDEN_JEV_KEY_REFERENCE,
  type WardenFile,
  wardenNamesJevKey,
} from '../../contract/index.ts';
import { kernelSecretSender } from '../../daemon/adapters/kernel-secret-sender.ts';
import { CallBudget, WardenDecisions } from '../../daemon/lib/decisions.ts';
import manifest from '../../manifest.ts';

const VALUE = 'jev-planted-key-value-9a1e';
/** The two switches an owner writes: the key's one reference, and the port's own. */
const NAMED = { key: WARDEN_JEV_KEY_REFERENCE };
const ON = { enabled: true };
const request: DecisionRequest = {
  case: 'watch',
  text: `deploy log tail ${VALUE}`,
  context: { question: 'Wake the lead?', facts: { probe: 'command' } },
};

async function rig(file: unknown, vault?: Record<string, string>, answer = { choice: 'yes', confidence: 0.92 }) {
  let secrets: SecretsPort | undefined;
  let config: ConfigPort | undefined;
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const half = implementDaemon(
    definePlugin({
      id: 'warden',
      title: 'Warden',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      permissions: manifest.permissions,
      data: { config: [WARDEN_CONFIG] },
    }),
    {
      build: ({ kernel }) => {
        secrets = kernel.secrets;
        config = kernel.config;
        return {};
      },
    },
  );
  const host = await testHost({
    plugins: [half],
    config: { 'warden.yaml': file },
    ...(vault === undefined ? {} : { vault }),
    fetch: async (url, init) => {
      sent.push({ url: url.href, headers: { ...(init?.headers as Record<string, string>) }, body: String(init?.body) });
      return Response.json({ answers: { wake: answer }, model: 'jev-latest' });
    },
  });
  if (secrets === undefined || config === undefined) throw new Error('not built');
  const live = config;
  const decisions = new WardenDecisions({
    config: () => ((live.file(WARDEN_CONFIG) ?? {}) as WardenFile).decisionApi,
    jevKeyNamed: () => wardenNamesJevKey((live.file(WARDEN_CONFIG) ?? {}) as WardenFile),
    authorizer: kernelSecretSender(secrets),
    stopwatch: { monotonicMs: () => 0 },
    // The vault's own masking stands in: the key text is masked before it leaves.
    redactor: { batch: async work => await work({ text: async text => text.replaceAll(VALUE, '[masked]') }) },
    budget: new CallBudget(() => Date.now()),
    warn: () => undefined,
  });
  return { host, decisions, sent };
}

describe('E13 the decision port over the kernel’s secret sender', () => {
  test('decisionApi switched on with no jev.key: the answer is null and nothing leaves, whatever the Vault holds', async () => {
    const { host, decisions, sent } = await rig({ decisionApi: ON }, { JEV_API_KEY: VALUE });
    expect(await decisions.decide(request)).toBeNull();
    expect(sent).toEqual([]);
    await host.stop();
  });

  test('jev.key named and decisionApi off (or not switched on): the answer is null and nothing leaves', async () => {
    for (const file of [{ jev: NAMED }, { jev: NAMED, decisionApi: { enabled: false } }]) {
      const { host, decisions, sent } = await rig(file, { JEV_API_KEY: VALUE });
      expect(await decisions.decide(request)).toBeNull();
      expect(sent).toEqual([]);
      await host.stop();
    }
  });

  test('with the key named the kernel places it on the request to api.typesafe.ai and the caller gets only the verdict', async () => {
    const { host, decisions, sent } = await rig({ jev: NAMED, decisionApi: ON }, { JEV_API_KEY: VALUE });
    const answer = await decisions.decide(request);
    expect(answer).toEqual({ verdict: 'wake', confidence: 0.92 });
    expect(sent.map(entry => new URL(entry.url).host)).toEqual(['api.typesafe.ai']);
    expect(sent[0]?.headers.authorization).toBe(`Bearer ${VALUE}`);
    // the reading itself was masked on its way out
    expect(sent[0]?.body).not.toContain(VALUE);
    expect(sent[0]?.body).toContain('[masked]');
    expect(JSON.stringify(answer)).not.toContain(VALUE);
    expect(JSON.stringify(host.logs)).not.toContain(VALUE);
    await host.stop();
  });

  test('a named key the Vault does not hold answers null and sends nothing', async () => {
    const { host, decisions, sent } = await rig({ jev: NAMED, decisionApi: ON });
    expect(await decisions.decide(request)).toBeNull();
    expect(sent).toEqual([]);
    await host.stop();
  });

  test('an endpoint on a host the manifest does not name is refused by the kernel: null, nothing sent', async () => {
    const { host, decisions, sent } = await rig(
      { jev: NAMED, decisionApi: { ...ON, endpoint: 'https://elsewhere.test/ask' } },
      { JEV_API_KEY: VALUE },
    );
    expect(await decisions.decide(request)).toBeNull();
    expect(sent).toEqual([]);
    await host.stop();
  });

  test('an answer below the handoff confidence is null', async () => {
    const { host, decisions } = await rig(
      { jev: NAMED, decisionApi: ON },
      { JEV_API_KEY: VALUE },
      { choice: 'no', confidence: 0.6 },
    );
    expect(await decisions.decide(request)).toBeNull();
    await host.stop();
  });
});
