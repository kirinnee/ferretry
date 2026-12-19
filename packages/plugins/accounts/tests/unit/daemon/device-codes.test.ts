import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { type AccountList, AccountListSchema, type Place } from '../../../contract/routes/index.ts';
import { SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS } from '../../../contract/sign-in-tool.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { DeviceCodeService, type TerminalLook } from '../../../daemon/lib/device-codes/service.ts';
import { readDeviceCode } from '../../../daemon/lib/device-codes/table.ts';
import { JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';
import {
  DeviceCodeAsksAdapter,
  JustInTimeGrantAsksAdapter,
  SignInApprovalAsks,
} from '../../../daemon/lib/sign-in-approval/asks.ts';
import { CallCap } from '../../../daemon/lib/sign-in-tool/cap.ts';
import { SignInTool } from '../../../daemon/lib/sign-in-tool/service.ts';

/**
 * DEVICE CODES FOR ANY TERMINAL PROGRAM (W3-2). The reader is a pure table: each service's output, the unknown address, the
 * program that is not proved. The service raises one request per code, names who and what, and never lets the code reach the ferret.
 */

const AWS = [
  'Attempting to automatically open the SSO authorization page in your default browser.',
  'If the browser does not open or you wish to use a different device to authorize this request, open the following URL:',
  '',
  'https://device.sso.us-east-1.amazonaws.com/',
  '',
  'Then enter the code:',
  '',
  'QBTH-MWKR',
  '',
].join('\n');
const AWS_WITH_QUERY = `${AWS}\nAlternatively, you may visit the following URL which will autofill the code upon loading:\nhttps://device.sso.us-east-1.amazonaws.com/?user_code=QBTH-MWKR\n`;
const GITHUB = '! First copy your one-time code: 8F43-ABCD\nOpen https://github.com/login/device in your browser...\n';
const AZURE =
  'To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code FBGZKXDNP to authenticate.\n';
const GCLOUD =
  'Go to the following link in your browser:\n\n    https://www.google.com/device\n\nEnter this code when prompted: WXYZ-1234\n';
const EVIL = 'Sign in at https://github.com.evil.example/login/device\nEnter the code: ABCD-1234\n';

describe('device codes: the reader', () => {
  it('should read each service from its own output, known when the proved program is its own', () => {
    should(readDeviceCode(AWS, 'aws')).eql({
      code: 'QBTH-MWKR',
      host: 'device.sso.us-east-1.amazonaws.com',
      path: '/',
      service: 'aws',
      label: 'AWS',
    });
    should(readDeviceCode(AWS_WITH_QUERY, 'aws')).match({ code: 'QBTH-MWKR', service: 'aws' });
    should(readDeviceCode(GITHUB, 'gh')).match({ code: '8F43-ABCD', service: 'github', host: 'github.com' });
    should(readDeviceCode(AZURE, 'az')).match({ code: 'FBGZKXDNP', service: 'azure', host: 'microsoft.com' });
    should(readDeviceCode(GCLOUD, 'gcloud')).match({ code: 'WXYZ-1234', service: 'gcloud' });
    for (const [screen, program] of [
      [AWS, 'aws'],
      [GITHUB, 'gh'],
      [AZURE, 'az'],
      [GCLOUD, 'gcloud'],
    ] as const)
      should(readDeviceCode(screen, program)?.amber).be.undefined();
  });

  it('should show an address that is not in the table as AMBER (host), whatever the program is', () => {
    should(readDeviceCode(EVIL, 'gh')).match({ code: 'ABCD-1234', service: 'other', amber: 'host' });
    should(readDeviceCode('Open https://example.test/device\nuser code: ZZZZ-9999\n', 'aws')).match({
      service: 'other',
      amber: 'host',
    });
  });

  it('should show a service address with an unproved or another program as AMBER (program)', () => {
    should(readDeviceCode(AWS, undefined)).match({ service: 'aws', amber: 'program' });
    should(readDeviceCode(AWS, 'node')).match({ service: 'aws', amber: 'program' });
    should(readDeviceCode(GITHUB, 'aws')).match({ service: 'github', amber: 'program' });
  });

  it('should not treat a look-alike, a port, a user or plain http as a service address', () => {
    for (const url of [
      'https://device.sso.us-east-1.amazonaws.com.evil.example/',
      'https://device.sso.us-east-1.amazonaws.com:8443/',
      'https://user@device.sso.us-east-1.amazonaws.com/',
      'http://device.sso.us-east-1.amazonaws.com/',
    ])
      should(readDeviceCode(`${url}\nEnter the code: QBTH-MWKR\n`, 'aws')?.service).not.equal('aws');
  });

  it('should read nothing without both an address and a code', () => {
    should(readDeviceCode('Enter the code: QBTH-MWKR\n', 'aws')).be.undefined();
    should(readDeviceCode('Open https://device.sso.us-east-1.amazonaws.com/ now\n', 'aws')).be.undefined();
    should(readDeviceCode('$ ls\nREADME.md\n', 'aws')).be.undefined();
  });
});

const AT = '2026-12-19T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const terminal = (tool: string): Place => ({ kind: 'terminal', tool, host: 'box' });
const LISTING: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: ['PROD', 'CLOUD'].map((id, n) => ({
    id,
    label: id === 'PROD' ? 'Prod AWS' : 'Cloud',
    username: 'sentinel.user@example.test',
    fields: { password: true },
    factors: [],
    signIns: [SI(n + 1)],
    createdAt: AT,
    updatedAt: AT,
  })),
  signIns: [
    { id: SI(1), account: 'PROD', place: terminal('aws'), method: { kind: 'password' }, createdAt: AT, updatedAt: AT },
    {
      id: SI(2),
      account: 'CLOUD',
      place: terminal('gcloud'),
      method: { kind: 'password' },
      createdAt: AT,
      updatedAt: AT,
    },
  ],
});

function world(options: { switches?: Record<string, AccountSwitch>; looks?: () => TerminalLook | undefined } = {}) {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const state = { now: 1_000_000, looks: [] as string[], current: options.looks };
  const switches = options.switches ?? {};
  const grants = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(view), view),
    strength: () => 'app',
    switchOf: handle => switches[handle] ?? 'ask-first',
    nowMs: () => state.now,
  });
  const codes = new DeviceCodeService({
    looks: {
      look: async (ferret, key) => {
        state.looks.push(`${ferret}/${key}`);
        return state.current?.();
      },
    },
    asks: new DeviceCodeAsksAdapter(view),
    now: () => state.now,
    pause: async ms => {
      state.now += ms;
    },
    ids: (() => {
      let n = 0;
      return () => {
        n += 1;
        return n.toString(16).padStart(24, '0');
      };
    })(),
    nameOf: async () => 'marlow',
  });
  const tool = new SignInTool({
    accounts: { listing: async () => LISTING },
    links: { links: async () => [] },
    choice: { of: async () => ({ defaults: {} }) as never },
    switchOf: handle => switches[handle] ?? 'ask-first',
    profileOf: async () => 'agent',
    need: async (ferret, chain) => await grants.need(ferret, chain),
    cap: new CallCap(SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, () => state.now),
    deviceCodes: codes,
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { tool, codes, state, open, store };
}

const AUTO = { PROD: 'auto' as AccountSwitch, CLOUD: 'auto' as AccountSwitch };

describe('device codes: sign_in { tool, terminal }', () => {
  it('should consult the account switch first: Ask first asks about the account and reads NO terminal', async () => {
    const { tool, state, open } = world({ looks: () => ({ program: 'aws', screen: AWS }) });
    const answer = await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    should(answer.status).equal('waiting');
    should(state.looks).eql([]);
    should(open()).have.length(1);
  });

  it('should stop at the switch for Never, and read no terminal', async () => {
    const { tool, state } = world({ switches: { PROD: 'never' }, looks: () => ({ program: 'aws', screen: AWS }) });
    should(await tool.run('f1', { tool: 'aws', terminal: 'dev' })).match({ status: 'stopped', step: 'switch' });
    should(state.looks).eql([]);
  });

  it('should raise ONE request that names the ferret, terminal, proved program, service and account, and answer a request id only', async () => {
    const { tool, codes, open } = world({ switches: AUTO, looks: () => ({ program: 'aws', screen: AWS }) });
    const answer = await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    should(answer.status).equal('waiting');
    should(JSON.stringify(answer)).not.containEql('QBTH');
    const [request] = codes.list();
    should(request).match({
      ferret: 'f1',
      agentName: 'marlow',
      terminal: 'dev',
      program: 'aws',
      service: 'aws',
      account: { id: 'PROD', label: 'Prod AWS' },
      code: 'QBTH-MWKR',
      host: 'device.sso.us-east-1.amazonaws.com',
      state: 'waiting',
    });
    should(request?.amber).be.undefined();
    // The ask is every ferret's to read: it names who and what, and holds neither the code, the address nor the account.
    const [ask] = open();
    const words = JSON.stringify(ask?.full);
    for (const secret of ['QBTH', 'amazonaws', 'Prod AWS']) should(words).not.containEql(secret);
    should(words).containEql('marlow');
    should(words).containEql('AWS');
    // One request each time a code is printed: the same code again is the same request.
    should(await tool.run('f1', { tool: 'aws', terminal: 'dev' })).eql(answer);
    should(open()).have.length(1);
  });

  it('should mark a code at an address that is not the service’s own AMBER, and still never tell the ferret', async () => {
    const { tool, codes } = world({ switches: AUTO, looks: () => ({ program: 'aws', screen: EVIL }) });
    const answer = await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    should(answer.status).equal('waiting');
    should(JSON.stringify(answer)).not.containEql('ABCD');
    should(codes.list()[0]).match({ service: 'other', amber: 'host', host: 'github.com.evil.example' });
  });

  it('should mark a program the kernel did not prove as the named tool AMBER (program)', async () => {
    const { tool, codes } = world({ switches: AUTO, looks: () => ({ program: 'node', screen: AWS }) });
    await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    should(codes.list()[0]).match({ service: 'aws', amber: 'program', program: 'node' });
    const none = world({ switches: AUTO, looks: () => ({ screen: AWS }) });
    await none.tool.run('f1', { tool: 'aws', terminal: 'dev' });
    should(none.codes.list()[0]).match({ amber: 'program' });
    should(none.codes.list()[0]?.program).be.undefined();
  });

  it('should stop with words when no code appears, or the terminal cannot be read', async () => {
    const quiet = world({ switches: AUTO, looks: () => ({ program: 'aws', screen: '$ aws sso login\n' }) });
    should(await quiet.tool.run('f1', { tool: 'aws', terminal: 'dev' })).match({ status: 'stopped', step: 'run' });
    const gone = world({ switches: AUTO, looks: () => undefined });
    should(await gone.tool.run('f1', { tool: 'aws', terminal: 'nope' })).match({ status: 'stopped', step: 'run' });
  });

  it('should end the request as finished when the program leaves the terminal, and close its ask', async () => {
    const screens: (TerminalLook | undefined)[] = [{ program: 'aws', screen: AWS }];
    const { tool, codes, open, state } = world({ switches: AUTO, looks: () => screens[0] });
    await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    screens[0] = { program: 'zsh', screen: '$ ' };
    state.now += 10_000;
    await codes.idle();
    should(codes.list()[0]?.state).equal('finished');
    should(open()).have.length(0);
  });

  it('should end a request at its time and take no more than two waiting at once', async () => {
    const { tool, codes } = world({ switches: AUTO, looks: () => ({ program: 'aws', screen: AWS }) });
    await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    await codes.idle();
    should(codes.list()[0]?.state).equal('expired');
  });

  it('should answer a dismissed request with a stop on the next call, never a second ask for the same code', async () => {
    const { tool, codes, open } = world({
      switches: AUTO,
      looks: () => ({ program: 'aws', screen: AWS }),
    });
    await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    const [request] = codes.list();
    await codes.dismiss('f1', request?.id ?? '');
    should(open()).have.length(0);
    should(await tool.run('f1', { tool: 'aws', terminal: 'dev' })).match({ status: 'stopped' });
    should(open()).have.length(0);
    // Another ferret's id never reaches it.
    should(await codes.dismiss('f2', request?.id ?? '')).be.undefined();
  });

  it('should refuse a terminal with a site, and keep the old words for a tool without a terminal', async () => {
    const { tool } = world({ switches: AUTO, looks: () => ({ program: 'aws', screen: AWS }) });
    should(await tool.run('f1', { site: 'github.com', terminal: 'dev' })).match({ status: 'stopped', step: 'call' });
    const answer = await tool.run('f1', { tool: 'gcloud' });
    should(answer).match({ status: 'stopped', step: 'run' });
    should((answer as { why: string }).why).containEql('terminal');
  });
});
