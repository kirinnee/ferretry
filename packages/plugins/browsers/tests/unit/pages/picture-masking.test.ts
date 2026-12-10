import { afterEach, describe, expect, it } from 'bun:test';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { AgentControlReader, FerretId, Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { ferret, type TestHost, testHost } from '@ferretry/kernel/testing';
import daemon, { buildBrowsers } from '../../../daemon/index.ts';
import { quietPairingUses } from '../../support/no-pairing-screen.ts';
import { Tabs } from '../../support/tabs.ts';

/**
 * CORE-4c-5: a picture's bytes (base64, up to 24 MiB, D: `MAX_SCREENSHOT_BASE64_CHARS`, `worker/protocol.ts:33`) are not text, so the
 * picture route masks every OTHER field of the answer and passes the bytes through; the vault is never asked to mask them
 * (the synchronous door would hold the thread for the whole picture, and refuse one over 64 KiB).
 */
const SECRET = 'hunter2-picture-secret';
const ALL_ON: AgentControlReader = { allows: async () => true };
const FERRETS = { get: async (id: string) => (id === 'f1' ? { name: id } : undefined) };
const ACT = '/v1/ferrets/f1/browser';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));

let held: TestHost | undefined;
afterEach(async () => {
  await held?.stop();
  held = undefined;
});

describe('the picture route does not mask a picture’s bytes as text', () => {
  it('a 1 MiB picture passes through unchanged, the title is masked, and no door is asked for more than the short fields', async () => {
    const asked: number[] = [];
    const scope: RedactionScope = {
      text: text => {
        asked.push(text.length);
        return star(text);
      },
      textAsync: async text => {
        asked.push(text.length);
        return star(text);
      },
      cells: grid => grid,
      lines: lines => lines.map(star),
    };
    const redaction: Redaction = { read: async fn => await fn(scope) };
    const tabs = new Tabs();
    const half = implementDaemon(daemon.manifest, {
      build: ctx => buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation } }),
    });
    const calling = 'f1' as FerretId;
    held = await testHost({
      plugins: [half],
      uses: { ferrets: FERRETS, agentControl: ALL_ON, ...quietPairingUses() },
      fakes: { vault: new FakeVault(), gate: new FakeGate() },
      gate: new StandInAdmission(request =>
        request.arrival.kind === 'local' && request.arrival.privileged ? ferretStanding(calling) : ownerStanding(),
      ),
      redaction,
    });
    await held.tool('browser_open', { name: 'dash', url: 'https://dash.example.test/' }, { as: ferret('f1') });
    await held.request('POST', ACT, { body: { action: 'activate-page', pageId: 'p1' }, as: ferret('f1') });
    tabs.pages = tabs.pages.map(page => (page.id === 'p1' ? { ...page, title: `Your key ${SECRET}` } : page));
    const picture = 'iVBORw0KGgo'.repeat(Math.ceil((1024 * 1024) / 11)).slice(0, 1024 * 1024);
    tabs.screenshotBase64 = picture;
    asked.length = 0;

    const response = await held.request('POST', ACT, { body: { action: 'screenshot' } });

    expect(response.status).toBe(200);
    const answer = response.json<{ result: { screenshotBase64: string; title: string } }>();
    expect(answer.result.screenshotBase64).toBe(picture);
    expect(answer.result.title).toBe(`Your key ${'*'.repeat(SECRET.length)}`);
    expect(response.body).not.toContain(SECRET);
    expect(asked.length).toBeGreaterThan(0);
    expect(Math.max(...asked)).toBeLessThan(64 * 1024);
  }, 60_000);
});
