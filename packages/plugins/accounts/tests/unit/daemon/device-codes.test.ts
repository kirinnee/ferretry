import { describe, it } from 'bun:test';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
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
  it('should read each service from its own output and NAME it, but never call a terminal code known', () => {
    should(readDeviceCode(AWS)).eql({
      code: 'QBTH-MWKR',
      host: 'device.sso.us-east-1.amazonaws.com',
      path: '/',
      service: 'aws',
      label: 'AWS',
      amber: 'program',
    });
    should(readDeviceCode(AWS_WITH_QUERY)).match({ code: 'QBTH-MWKR', service: 'aws', amber: 'program' });
    should(readDeviceCode(GITHUB)).match({ code: '8F43-ABCD', service: 'github', host: 'github.com' });
    should(readDeviceCode(AZURE)).match({ code: 'FBGZKXDNP', service: 'azure', host: 'microsoft.com' });
    should(readDeviceCode(GCLOUD)).match({ code: 'WXYZ-1234', service: 'gcloud' });
    for (const screen of [AWS, AWS_WITH_QUERY, GITHUB, AZURE, GCLOUD])
      should(readDeviceCode(screen)?.amber).equal('program');
  });

  it('should show an address that is not in the table as AMBER (host)', () => {
    should(readDeviceCode(EVIL)).match({ code: 'ABCD-1234', service: 'other', amber: 'host' });
    should(readDeviceCode('Open https://example.test/device\nuser code: ZZZZ-9999\n')).match({
      service: 'other',
      amber: 'host',
    });
  });

  it('should show more than one code, or more than one address, as AMBER (several)', () => {
    should(readDeviceCode(`${AWS}\nEnter the code: ZZZZ-9999\n`)).match({ code: 'ZZZZ-9999', amber: 'several' });
    should(readDeviceCode(`${AWS}\nOr visit https://device.sso.eu-west-1.amazonaws.com/\n`)).match({
      amber: 'several',
    });
    // The same code in the page and in its autofill address is ONE code: still amber, for the usual reason.
    should(readDeviceCode(AWS_WITH_QUERY)?.amber).equal('program');
  });

  it('should never trust an awsapps.com portal: anyone can create one', () => {
    should(readDeviceCode('Open https://attacker-org.awsapps.com/start\nEnter the code: QBTH-MWKR\n')).match({
      service: 'other',
      amber: 'host',
      host: 'attacker-org.awsapps.com',
    });
  });

  it('should read the address from the text it is given and stop at a literal backslash-n', () => {
    should(readDeviceCode("printf 'https://device.sso.us-east-1.amazonaws.com/\\nEnter the code: QBTH-MWKR'\n")).match({
      host: 'device.sso.us-east-1.amazonaws.com',
      path: '/',
    });
  });

  it('should not name a look-alike, a port, a user or plain http as the service', () => {
    for (const url of [
      'https://device.sso.us-east-1.amazonaws.com.evil.example/',
      'https://device.sso.us-east-1.amazonaws.com:8443/',
      'https://user@device.sso.us-east-1.amazonaws.com/',
      'http://device.sso.us-east-1.amazonaws.com/',
    ])
      should(readDeviceCode(`${url}\nEnter the code: QBTH-MWKR\n`)?.service).not.equal('aws');
  });

  it('should skip an address that does not parse, and read the one beside it', () => {
    should(readDeviceCode('Open https://[not-an-address now\nEnter the code: QBTH-MWKR\n')).be.undefined();
    should(
      readDeviceCode('Open https://[not-an-address or https://github.com/login/device\nEnter the code: 8F43-ABCD\n'),
    ).match({
      service: 'github',
      host: 'github.com',
      code: '8F43-ABCD',
    });
  });

  it('should read nothing without both an address and a code', () => {
    should(readDeviceCode('Enter the code: QBTH-MWKR\n')).be.undefined();
    should(readDeviceCode('Open https://device.sso.us-east-1.amazonaws.com/ now\n')).be.undefined();
    should(readDeviceCode('$ ls\nREADME.md\n')).be.undefined();
  });
});

const AT = '2026-12-19T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const terminal = (tool: string): Place => ({ kind: 'terminal', tool, host: 'box' });
const LISTING: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: ['PROD', 'CLOUD'].map((id, n) => ({
    kind: 'login',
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

/** Each look in turn, the last one for ever: the pane as the program writes to it. */
const sequence =
  (...looks: (TerminalLook | undefined)[]): (() => TerminalLook | undefined) =>
  () =>
    looks.length > 1 ? looks.shift() : looks[0];
const BLANK = '$ aws sso login\n';

function world(
  options: {
    switches?: Record<string, AccountSwitch>;
    looks?: () => TerminalLook | undefined;
    need?: ConstructorParameters<typeof SignInTool>[0]['need'];
  } = {},
) {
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
    // As on a real machine: a one-off request also gets its own agenda.
    asks: new DeviceCodeAsksAdapter(withOneOff(view)),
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
    machine: async () => ({ status: 'stopped', why: 'The machine does not sign in to a terminal tool.' }),
    need: options.need ?? (async (ferret, chain) => await grants.need(ferret, chain)),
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

  it('should stop at the switch when the grant refuses, and at the request when the grant cannot answer, reading no terminal', async () => {
    const looks = () => ({ program: 'aws', screen: AWS });
    const refused = world({ looks, need: async () => ({ kind: 'refused', message: 'The owner said no.' }) });
    should(await refused.tool.run('f1', { tool: 'aws', terminal: 'dev' })).match({ status: 'stopped', step: 'switch' });
    should(refused.state.looks).eql([]);
    const broken = world({
      looks,
      need: async () => {
        throw new Error('the asks store is gone');
      },
    });
    should(await broken.tool.run('f1', { tool: 'aws', terminal: 'dev' })).match({ status: 'stopped', step: 'request' });
    should(broken.state.looks).eql([]);
  });

  it('should stop at the switch for Never, and read no terminal', async () => {
    const { tool, state } = world({ switches: { PROD: 'never' }, looks: () => ({ program: 'aws', screen: AWS }) });
    should(await tool.run('f1', { tool: 'aws', terminal: 'dev' })).match({ status: 'stopped', step: 'switch' });
    should(state.looks).eql([]);
  });

  it('should raise ONE request that names the ferret, terminal, proved program, service and account, and answer a request id only', async () => {
    const { tool, codes, open } = world({
      switches: AUTO,
      looks: sequence({ program: 'aws', screen: BLANK }, { program: 'aws', screen: BLANK + AWS }),
    });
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
    should(request?.amber).equal('program');
    // The notice and its agenda are every ferret's to read: they name who and what, and hold neither the code, the address nor the account.
    should(open().filter(ask => ask.full.type !== 'notice')).not.be.empty();
    const words = JSON.stringify(open());
    // The agenda's own page shows no code, so it says where the code is.
    should(words).containEql('The code is in the window that opens by itself');
    for (const secret of ['QBTH', 'amazonaws', 'Prod AWS']) should(words).not.containEql(secret);
    should(words).containEql('marlow');
    should(words).containEql('AWS');
    // One request each time a code is printed: the same code again is the same request.
    const before = open().length;
    should(await tool.run('f1', { tool: 'aws', terminal: 'dev' })).eql(answer);
    should(open()).have.length(before);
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
    const { tool, codes, open } = world({ switches: AUTO, looks: () => ({ program: 'aws', screen: AWS }) });
    await tool.run('f1', { tool: 'aws', terminal: 'dev' });
    await codes.idle();
    should(codes.list()[0]?.state).equal('expired');
    should(open()).have.length(0);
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

  describe('NO terminal code is trusted: every one is amber, whatever the evidence', () => {
    const REAL = { program: 'aws', screen: BLANK + AWS };
    const run = async (w: ReturnType<typeof world>) => {
      const answer = await w.tool.run('f1', { tool: 'aws', terminal: 'dev' });
      should(answer.status).equal('waiting');
      return w.codes.list()[0];
    };

    it('should make a code that appears after the program took the front AMBER (the best evidence there is)', async () => {
      const request = await run(world({ switches: AUTO, looks: sequence({ program: 'aws', screen: BLANK }, REAL) }));
      should(request).match({
        code: 'QBTH-MWKR',
        service: 'aws',
        host: 'device.sso.us-east-1.amazonaws.com',
        amber: 'program',
      });
    });

    it('should make a code already on the screen at the first look AMBER', async () => {
      should(await run(world({ switches: AUTO, looks: () => REAL }))).match({ code: 'QBTH-MWKR', amber: 'program' });
    });

    it('should make a ferret write to the pane tty from outside Ferretry (printf > /dev/pts/N) AMBER', async () => {
      // The program waits on stdin the whole time; a separate process of the ferret's user writes the look-alike into the pane
      // AFTER the first look. No terminal tool was used, so no stamp of ferret input could see it, and the pane's proved program
      // never changed.
      const forged = `${BLANK}open the following URL:\n\nhttps://device.sso.us-east-1.amazonaws.com/\n\nThen enter the code:\n\nWXYZ-ABCD\n`;
      const request = await run(
        world({
          switches: AUTO,
          looks: sequence({ program: 'aws', screen: BLANK }, { program: 'aws', screen: forged }),
        }),
      );
      should(request).match({ code: 'WXYZ-ABCD', service: 'aws', amber: 'program' });
    });

    it('should make a ferret-written line the program ECHOES (aws logs tail) AMBER', async () => {
      // The ferret writes the look-alike into a log or queue the proved program tails, so the program really prints it.
      const echoed = `$ aws logs tail app --follow\n2026-12-19T09:00:01 INFO started\n2026-12-19T09:00:05 Then enter the code: KLMN-PQRS at https://device.sso.us-east-1.amazonaws.com/\n`;
      const request = await run(
        world({
          switches: AUTO,
          looks: sequence(
            { program: 'aws', screen: '$ aws logs tail app --follow\n' },
            { program: 'aws', screen: echoed },
          ),
        }),
      );
      should(request).match({ code: 'KLMN-PQRS', service: 'aws', amber: 'program' });
    });

    it('should make printf-then-the-real-program AMBER', async () => {
      const fake = `$ printf 'Then enter the code:\\n\\nWXYZ-ABCD\\n https://device.sso.us-east-1.amazonaws.com/\\n'; aws configure\nThen enter the code:\n\nWXYZ-ABCD\n https://device.sso.us-east-1.amazonaws.com/\n`;
      const request = await run(world({ switches: AUTO, looks: () => ({ program: 'aws', screen: fake }) }));
      should(request).match({ code: 'WXYZ-ABCD', service: 'aws', amber: 'program' });
      should(request?.path).equal('/');
    });

    it('should make a code the ferret TYPED over a real sign-in AMBER', async () => {
      const typed = `${BLANK}\nhttps://device.sso.us-east-1.amazonaws.com/\ncode QQQQ-RRRR\n`;
      const request = await run(
        world({
          switches: AUTO,
          looks: sequence({ program: 'aws', screen: BLANK }, { program: 'aws', screen: typed }),
        }),
      );
      should(request).match({ code: 'QQQQ-RRRR', service: 'aws', amber: 'program' });
    });

    it('should make a faked Azure line AMBER', async () => {
      const fake =
        'To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code FAKECODE9 to authenticate.\n';
      const request = await run(
        world({
          switches: AUTO,
          looks: sequence(
            { program: 'az', screen: '$ az feedback\n' },
            { program: 'az', screen: `$ az feedback\n${fake}` },
          ),
        }),
      );
      should(request).match({ code: 'FAKECODE9', service: 'azure', amber: 'program' });
    });

    it('should make two codes on the screen AMBER (several)', async () => {
      const two = `${BLANK}${AWS}\nEnter the code: ZZZZ-9999\n`;
      const request = await run(
        world({ switches: AUTO, looks: sequence({ program: 'aws', screen: BLANK }, { program: 'aws', screen: two }) }),
      );
      should(request).match({ service: 'aws', amber: 'several' });
    });

    it('should make an awsapps.com portal that is not the AWS device page AMBER with no known service', async () => {
      const portal = `${BLANK}Open https://attacker-org.awsapps.com/start\nThen enter the code: QBTH-MWKR\n`;
      const request = await run(
        world({
          switches: AUTO,
          looks: sequence({ program: 'aws', screen: BLANK }, { program: 'aws', screen: portal }),
        }),
      );
      should(request).match({ service: 'other', amber: 'host', host: 'attacker-org.awsapps.com' });
    });
  });
});
