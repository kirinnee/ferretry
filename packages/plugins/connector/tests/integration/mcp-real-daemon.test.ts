import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { chmod, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type RealDaemon, bootRealDaemon, SEEDED_FERRET } from '../support/daemon.ts';
import { listeningAt, type SignedIn, signIn } from '../support/mcp-client.ts';
import { DEAD_CONNECTION_TEXT } from '../../daemon/lib/oauth/model.ts';

/**
 * THE MCP ENDPOINT ON A REAL DAEMON (U4): the production `fyd` (every real plugin, Agenda on), the real `fy` as the owner and as
 * two seeded ferrets, and the official MCP SDK client at the connector's own address — dynamic client registration, the
 * owner's approval at the machine, the token, `initialize`, every one of the eleven tools through the daemon's REAL routes
 * and Gate as the connector principal, the per-grant budget, then a revoke and the 401 that says how to reconnect.
 * Fake values only, loopback only, a loopback port the system picks for its own listener (the first one the daemon binds), and a port-less callback address.
 */
let ORIGIN = '';

// Every credential-shaped value below is assembled from pieces so no real-looking token sits in the source.
const part = (...pieces: string[]): string => pieces.join('');
const SESSION_TOKEN = part('fys', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfG');
const DEVICE_TOKEN = part('fyd', '_', 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210ZyXwVuT');
const DIGEST = part('9f86d081884c7d659a2feaa0c55ad015', 'a3bf4f1b2b0b822cd15d6c15b0f00a08');
const VAULT_VALUE = part('correct-horse-', 'battery-staple-', 'e2e');

let daemon: RealDaemon;
let project: string;
beforeAll(async () => {
  project = await mkdtemp(join(tmpdir(), 'fy-mcp-project-'));
  await chmod(project, 0o700);
  daemon = await bootRealDaemon(
    {},
    { workOn: true, ferrets: [{ id: 'e2e-lead' }, { id: 'e2e-helper', parent: 'e2e-lead' }] },
  );
}, 240_000);
afterAll(async () => {
  await daemon?.dispose();
});

const mcpUrl = (): URL => new URL(`${ORIGIN}/mcp`);
let mcp: SignedIn;
const call = async (name: string, args: Record<string, unknown> = {}) => await mcp.call(name, args);

describe('an MCP client signs in and uses the tools on a real daemon', () => {
  test('the owner confirms the connector at the machine, and it listens at its own address', async () => {
    ORIGIN = await listeningAt(daemon);
    expect(ORIGIN).toStartWith('http://127.0.0.1:');
  }, 120_000);

  test('DCR → authorize → the match code → the owner approves at the machine → token → initialize', async () => {
    mcp = await signIn(daemon, ORIGIN);
    expect(mcp.client.getServerVersion()?.name).toBe('ferretry');
  }, 60_000);

  test('tools/list offers all eleven to a fleet:write grant', async () => {
    const names = (await mcp.client.listTools()).tools.map(tool => tool.name).sort();
    expect(names).toEqual(
      [
        'answer_attention',
        'get_attention',
        'get_ferret',
        'get_ferret_output',
        'list_attention',
        'list_ferrets',
        'restart_ferret',
        'send_to_ferret',
        'snooze_attention',
        'spawn_ferret',
        'stop_ferret',
      ].sort(),
    );
  });

  test('list_ferrets, get_ferret and get_ferret_output read the real fleet', async () => {
    const listed = await call('list_ferrets');
    expect(listed.text).toContain('3 ferrets running');
    expect(listed.text).toContain('E2e-lead');
    const one = await call('get_ferret', { ferret: 'e2e-lead' });
    expect(one.isError, one.text).toBe(false);
    expect(one.text).toContain('E2e-lead');
    const out = await call('get_ferret_output', { ferret: 'e2e-lead' });
    // A seeded ferret has no transcript: the daemon's own sentence reaches Claude, as a refusal, unchanged.
    expect(out).toEqual({ text: 'session e2e-lead has no transcript this daemon can prove is its own', isError: true });
  });

  // An item is listed by its short `title` (owner, 2026-12-23); what it is about stands beside it.
  const REGION_ASK = 'Which region should the relay use?';
  const REGION_TITLE = 'Region choice';
  const REGION_ABOUT = 'The relay needs a home.';
  const REGION_WHY = 'The relay lets a phone reach this computer.';
  const NOTES_ABOUT = 'The notes of the Friday release.';
  const NOTES_TITLE = 'Release notes';

  const LAMP = itemFile({
    type: 'choice',
    newTopic: 'Lamp',
    title: 'Lamp',
    about: 'The lamp of the porch.',
    context:
      'The porch is dark, and guests come on Friday. The old lamp broke last week, and two lamps fit the socket.',
    where: 'Two lamps are left.',
    tabs: 'not-needed',
    options: [{ label: 'Red' }, { label: 'Blue' }],
    recommended: 'Red',
    why: 'It is the warm one.',
    after: 'I put it up.',
  }) as const;

  const raise = async (name: string, item: Readonly<Record<string, unknown>>) => {
    const file = join(project, name);
    await writeFile(file, JSON.stringify(item));
    return await daemon.fyAs('e2e-lead', ['agenda', 'add', '--file', file, '--json']);
  };

  test('the agenda: an item is read whole, its secrets masked in every part of it, then put off and answered', async () => {
    // A real vault value, and two items a real ferret raised that carry it, a session token, a device token and a digest.
    expect((await daemon.call('POST', '/v1/secrets', { name: 'E2E_VAULT_VALUE', value: VAULT_VALUE })).status).toBe(
      200,
    );
    const added = await raise(
      'region.yaml',
      itemFile({
        type: 'choice',
        newTopic: REGION_TITLE,
        title: REGION_TITLE,
        about: `${REGION_ABOUT} token ${SESSION_TOKEN}`,
        context: `${REGION_WHY} It is new, and it ships on Friday, so its region comes first. value ${VAULT_VALUE}`,
        where: `The relay is built. device ${DEVICE_TOKEN}`,
        need: REGION_ASK,
        tabs: [{ id: 'costs', title: 'Costs', body: `| eu | us |\n| -- | -- |\n| 4 | ${DIGEST} |` }],
        options: [{ label: 'eu-west', detail: `Near. ${SESSION_TOKEN}` }, { label: 'us-east' }],
        recommended: 'eu-west',
        why: 'It is the nearest one.',
        after: 'I set the relay up there.',
      }),
    );
    expect(added.code, added.err).toBe(0);
    const note = await raise(
      'notes.yaml',
      itemFile({
        type: 'todo',
        newTopic: NOTES_TITLE,
        title: NOTES_TITLE,
        about: NOTES_ABOUT,
        context: 'The release goes out on Friday. Its notes are written, and nobody but me has read them until now.',
        where: `The notes are ready. digest ${DIGEST}, value ${VAULT_VALUE}`,
        need: 'Read the notes once.',
        tabs: 'not-needed',
        steps: [{ id: 'read', text: 'Read the notes' }],
        after: 'I send them to the team.',
      }),
    );
    expect(note.code, note.err).toBe(0);

    const list = await call('list_attention');
    expect(list.text).toContain(`${REGION_TITLE} — ${REGION_ASK} Options: eu-west, us-east (recommended: eu-west).`);
    const idOf = (title: string) =>
      new RegExp(`\\^(A\\d+) — from E2e-lead — ${title.replaceAll('?', '\\?')}`, 'u').exec(list.text)?.[1] ?? '';
    const region = idOf(REGION_TITLE);
    const notes = idOf(NOTES_TITLE);
    expect(region).not.toBe('');
    const whole = await call('get_attention', { item: region });
    expect(whole.isError, whole.text).toBe(false);
    const second = await call('get_attention', { item: notes });
    expect(second.isError, second.text).toBe(false);
    // The raw board DOES hold them (the owner's own read is the daemon's, unmasked), so the masking below is the connector's work.
    const rawOf = async (id: string) => (await daemon.call('GET', `/v1/ferrets/e2e-lead/agenda/${id}`)).text;
    const raw = `${await rawOf(region)}\n${await rawOf(notes)}`;
    for (const secret of [SESSION_TOKEN, DEVICE_TOKEN, DIGEST, VAULT_VALUE]) expect(raw).toContain(secret);
    // The e2e that matters: no credential shape, digest or Vault value reaches Claude, whichever door it leaves by.
    for (const secret of [SESSION_TOKEN, DEVICE_TOKEN, DIGEST, VAULT_VALUE]) {
      expect(whole.text, secret.slice(0, 6)).not.toContain(secret);
      expect(second.text, secret.slice(0, 6)).not.toContain(secret);
      expect(list.text).not.toContain(secret);
    }
    // The four masked places are SEEN, in a field that is given out: a value that is missing was masked, not left out with its field.
    expect(whole.text).toContain(`${REGION_ABOUT} token [redacted]`);
    expect(second.text).toContain(NOTES_ABOUT);
    expect(second.text).toContain('The notes are ready. digest [redacted], value [redacted');
    // Every part of it comes: what it asks, its context, each option with what it means, and its tab, a table still a table.
    expect(whole.text).toContain(`The question: ${REGION_ASK}`);
    expect(whole.text).toContain(`## Now\n${REGION_WHY}`);
    expect(whole.text).toContain(
      '- eu-west — Near. [redacted]\n- us-east\nRecommended: eu-west — It is the nearest one.',
    );
    expect(whole.text).toContain('## Costs\n| eu | us |\n| -- | -- |\n| 4 | [redacted] |');
    expect(whole.text).toContain('After the answer: I set the relay up there.');
    const snoozed = await call('snooze_attention', { item: region, duration: '2h' });
    expect(snoozed.isError, snoozed.text).toBe(false);
    const read = async (id: string) =>
      JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as { state: string; waiting: string };
    expect(await read(region)).toMatchObject({ state: 'open', waiting: 'snoozed' });
    const unread = await call('answer_attention', { item: region, answer: 'neither of them' });
    expect(unread.isError, unread.text).toBe(true);
    const answered = await call('answer_attention', { item: notes, answer: 'done' });
    expect(answered.isError, answered.text).toBe(false);
    expect(await read(notes)).toMatchObject({ state: 'answered', closedAs: 'answered' });
    const after = (await call('list_attention')).text;
    expect(after).not.toContain(REGION_TITLE);
    expect(after).not.toContain(NOTES_TITLE);

    // A choice is answered by its option; the words an item was read by are the ones that count.
    const again = await raise('lamp.yaml', itemFile({ ...LAMP, need: 'Which lamp?' }));
    expect(again.code, again.err).toBe(0);
    const lamp = /\^(A\d+) — from E2e-lead — Lamp/u.exec((await call('list_attention')).text)?.[1] ?? '';
    const changed = join(project, 'lamp-2.yaml');
    const written = await daemon.fyAs('e2e-lead', ['agenda', 'show', lamp, '--yaml']);
    await writeFile(changed, written.out.replace('Which lamp?', 'Which lamp now?'));
    const put = await daemon.fyAs('e2e-lead', [
      'agenda',
      'put',
      lamp,
      '--file',
      changed,
      '--still-true',
      'about,where,context,recommended,options',
    ]);
    expect(put.code, put.err).toBe(0);
    const stale = await call('answer_attention', { item: lamp, answer: 'Red' });
    expect(stale.isError, stale.text).toBe(true);
    expect(stale.text).toStartWith('That question changed, so nothing was sent; here it is now: ');
    expect(stale.text).toContain('Which lamp now?');
    const version = Number(/say version (\d+)/u.exec(stale.text)?.[1]);
    const heard = await call('answer_attention', { item: lamp, answer: 'red', version });
    expect(heard.isError, heard.text).toBe(false);
    const said = JSON.parse((await daemon.call('GET', `/v1/agendas/${lamp}`)).text) as {
      agenda: { rounds: { reply?: { answer: { effect: string; choice?: string } } }[] };
    };
    expect(said.agenda.rounds.at(-1)?.reply?.answer).toMatchObject({ effect: 'choose', choice: 'red' });
  }, 60_000);

  test('the agenda: an item from before is still read by its title and question, its secrets masked, then snoozed and answered', async () => {
    // As the old command sent it: a home that was updated still holds such items.
    const before = async (title: string, asked: Readonly<Record<string, unknown>>) => {
      const sent = await daemon.call(
        'POST',
        `/v1/ferrets/${SEEDED_FERRET}/agenda`,
        {
          action: 'add',
          source: 'agent-raised',
          sourceRef: null,
          subject: title,
          title,
          kind: 'reply',
          howToResolve: 'Answer this item on the agenda (it records who answered).',
          ask: { kind: 'open-question' },
          ...asked,
        },
        { authorization: `Bearer ${daemon.ferretToken}`, 'x-fy-request-id': crypto.randomUUID() },
      );
      expect(sent.status, sent.text).toBe(200);
    };
    await before('Badge colour', {
      why: `Which colour? token ${SESSION_TOKEN}, device ${DEVICE_TOKEN}`,
      premise: 'The badge ships Friday',
      context: 'Two colours are near',
    });
    await before('Badge notes', { why: 'Read the notes', premise: 'Friday release', context: 'Read them once' });
    const list = (await call('list_attention')).text;
    const idOf = (title: string) => new RegExp(`\\^(A\\d+) — [^\\n]*${title}`, 'u').exec(list)?.[1] ?? '';
    const colour = idOf('Badge colour');
    const whole = await call('get_attention', { item: colour });
    expect(whole.isError, whole.text).toBe(false);
    expect(whole.text).toContain('Which colour? token [redacted], device [redacted]');
    for (const secret of [SESSION_TOKEN, DEVICE_TOKEN]) {
      expect(whole.text, secret.slice(0, 6)).not.toContain(secret);
      expect(list).not.toContain(secret);
    }
    const snoozed = await call('snooze_attention', { item: colour, duration: '2h' });
    expect(snoozed.isError, snoozed.text).toBe(false);
    const open = await daemon.call('GET', '/v1/agenda/open');
    const parked = JSON.parse(open.text) as { sessions: { items: { id: string; parked?: { reason: string } }[] }[] };
    const item = parked.sessions.flatMap(session => session.items).find(entry => entry.id === colour);
    expect(item?.parked?.reason).toBe('snoozed');
    const answered = await call('answer_attention', { item: idOf('Badge notes'), answer: 'read it' });
    expect(answered.isError, answered.text).toBe(false);
    const after = (await call('list_attention')).text;
    expect(after).not.toContain('Badge colour');
    expect(after).not.toContain('Badge notes');
  }, 60_000);

  test('send_to_ferret, restart_ferret, stop_ferret and spawn_ferret go through the real routes, and the journal names the connector', async () => {
    const sent = await call('send_to_ferret', { ferret: 'e2e-lead', message: 'please look at the relay' });
    // A seeded ferret has no live agent: the daemon's own sentence reaches Claude as it is, as a failure, and is recorded.
    expect(sent).toEqual({ text: 'session e2e-lead has no live agent to type into; revive it first', isError: true });
    const restarted = await call('restart_ferret', { ferret: 'e2e-helper' });
    expect(restarted).toEqual({
      text: 'E2e-helper is busy, so I queued the restart for when it is idle.',
      isError: false,
    });
    const stopped = await call('stop_ferret', { ferret: 'e2e-helper' });
    expect(stopped.isError, stopped.text).toBe(false);
    expect(JSON.parse((await daemon.call('GET', '/v1/ferrets/e2e-helper')).text).state).toBe('stopped');
    expect(
      (await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path: project, name: 'e2e-project' }))
        .status,
    ).toBeLessThan(300);
    // The daemon will not write a credential under a state home others can write; this box's umask makes one.
    for (const dir of ['', 'state', 'state/ferrets']) await chmod(join(daemon.home, dir), 0o700);
    const spawned = await call('spawn_ferret', { task: 'check the relay', project: 'e2e-project' });
    // The start passed Gate (fleet.configure for the connector principal), the project fence and the start checks, and was
    // stopped only at the launch itself, by this daemon's test mode (it will not run a real agent): the daemon's own sentence.
    expect(spawned.isError).toBe(true);
    expect(spawned.text).toContain('test mode refused to launch a real claude/codex');

    // Whoever did it, the machine's own log names the connector — never this computer — against the grant.
    const audit = (await daemon.call('GET', '/v1/audit')).text;
    expect(audit).toContain('connector.tool');
    expect(audit).toContain('"kind":"connector"');
  }, 60_000);

  test("the operator's daemon-wide grants narrow the connector call by call: restart and spawn need fleet.configure, every tool needs fleet.use", async () => {
    const grants = async (text: string) => {
      const put = await daemon.call('PUT', '/v1/config/file', { path: 'gate.yaml', text });
      expect(put.status, put.text).toBe(200);
    };
    const configureOff = 'The machine owner has turned off remote fleet access (fleet.configure), which this needs.';
    try {
      await grants('grants:\n  fleet:\n    configure: false\n');
      expect(await call('restart_ferret', { ferret: 'e2e-lead' })).toEqual({ text: configureOff, isError: true });
      expect(await call('spawn_ferret', { task: 'x', project: 'e2e-project' })).toEqual({
        text: configureOff,
        isError: true,
      });
      // Reading and the fleet.use acts are untouched by a narrowed configure axis.
      expect((await call('list_ferrets')).isError).toBe(false);
      await grants('grants:\n  fleet:\n    use: false\n');
      const refused = 'The machine owner has turned off remote fleet access (fleet.use).';
      for (const [name, args] of [
        ['list_ferrets', {}],
        ['list_attention', {}],
        ['get_attention', { item: 'A1' }],
      ] as const)
        expect(await call(name, args)).toEqual({ text: refused, isError: true });
    } finally {
      await grants('grants: {}\n');
    }
    expect((await call('list_ferrets')).isError).toBe(false);
  }, 60_000);

  test('the 31st agenda call in a minute is a 429 with Retry-After, and a stranger still gets only a 401', async () => {
    const token = mcp.tokens()?.access_token ?? '';
    const act = async () =>
      await fetch(mcpUrl(), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'snooze_attention', arguments: { item: 'A9999', duration: '1h' } },
        }),
      });
    let limited: Response | undefined;
    for (let n = 0; n < 35 && limited === undefined; n += 1) {
      const answer = await act();
      if (answer.status === 429) limited = answer;
      else expect(answer.status).toBe(200);
    }
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(
      (await fetch(mcpUrl(), { method: 'POST', headers: { authorization: `Bearer fyc_at_${'x'.repeat(43)}` } })).status,
    ).toBe(401);
  }, 60_000);

  test('nothing the daemon wrote holds a token, and the calls log is 0600 and names write tools only', async () => {
    const token = mcp.tokens()?.access_token ?? '';
    const refresh = mcp.tokens()?.refresh_token ?? '';
    const dir = join(daemon.home, 'state/connector');
    const calls = await readFile(join(dir, 'calls.jsonl'), 'utf8');
    expect((await stat(join(dir, 'calls.jsonl'))).mode & 0o777).toBe(0o600);
    const tools = new Set(
      calls
        .trim()
        .split('\n')
        .map(line => (JSON.parse(line) as { tool: string }).tool),
    );
    for (const read of ['list_ferrets', 'get_ferret', 'get_ferret_output', 'list_attention', 'get_attention'])
      expect(tools.has(read), read).toBe(false);
    for (const secret of [token, refresh, SESSION_TOKEN, DEVICE_TOKEN, DIGEST, VAULT_VALUE]) {
      expect(calls).not.toContain(secret);
      expect((await daemon.call('GET', '/v1/audit')).text).not.toContain(secret);
    }
  });

  test('the owner revokes the grant: the next call is a 401 that says how to reconnect', async () => {
    const grants = (await daemon.fy(['mcp-server', '--json'])).json as { grants: { id: string }[] };
    const revoked = await daemon.fy(['mcp-server', 'revoke', grants.grants[0]?.id ?? '']);
    expect(revoked.code, revoked.err).toBe(0);
    const answer = await fetch(mcpUrl(), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${mcp.tokens()?.access_token ?? ''}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(answer.status).toBe(401);
    expect(answer.headers.get('www-authenticate')).toContain('invalid_token');
    expect(((await answer.json()) as { error_description: string }).error_description).toBe(DEAD_CONNECTION_TEXT);
  });
});
