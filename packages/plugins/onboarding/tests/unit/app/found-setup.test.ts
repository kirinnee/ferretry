/** Where the person's own Claude Code runs, and the one press that takes it over. */
import { describe, it } from 'bun:test';
import should from 'should';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { findSetup, foundLine, foundTitle, takeSetup } from '../../../app/features/found-setup/found-setup.ts';
import { readSetupScanAhead } from '../../../app/features/setup-flow/machine-scan.ts';
import { foundScan } from '../../fixtures/express-machine.ts';

const BEDROCK = { preset: 'amazon-bedrock', name: 'Amazon Bedrock', detail: 'profile acme' };

function machine(
  options: { readonly held?: readonly string[]; readonly makes?: string; readonly refuses?: string } = {},
) {
  const logins = [...(options.held ?? [])];
  const sent: unknown[] = [];
  const client = {
    call: async (route: string, init: { body?: unknown } = {}) => {
      switch (route) {
        case 'GET /v1/runtimes/setup/scan':
          return foundScan(BEDROCK);
        case 'GET /v1/logins':
          return {
            format: 1,
            machine: 'm',
            logins: [
              sampleLogin('claude-you', { store: 'host' }),
              ...logins.map(id => sampleLogin(id, { store: 'environment' })),
            ],
          };
        case 'POST /v1/runtimes/proposals':
          sent.push(init.body);
          if (options.refuses !== undefined) throw new Error(options.refuses);
          return { id: 'p1' };
        case 'POST /v1/runtimes/proposals/:proposalId/apply':
          if (options.makes !== undefined) logins.push(options.makes);
          return { outcome: 'executed', executor: 'setup', summary: 's' };
        default:
          throw new Error(`no answer for ${route}`);
      }
    },
  };
  return { client: client as never, sent };
}

describe('what the person’s own Claude Code runs on', () => {
  it('is read from the machine’s scan, in the words of a person', async () => {
    const { client } = machine();
    // Nobody read the machine yet: that is not "nothing found".
    await findSetup(client).should.be.rejected();
    readSetupScanAhead(client);
    should(await findSetup(client)).eql(BEDROCK);
    should(foundTitle(BEDROCK)).equal('Your Claude runs on Amazon Bedrock');
    should(foundLine(BEDROCK)).equal('Profile acme. Use it here: your settings and skills come along.');
    should(foundLine({ name: 'gate.example.test' })).equal('Use it here: your settings and skills come along.');
  });

  it('says a missing key instead of offering what could not answer', () => {
    const own = { name: 'gate.example.test', detail: 'your own gateway' };
    should(foundLine({ ...own, lacksKey: 'command' })).equal(
      'Your own gateway. A command gives it its key, and we do not copy that. Enter the key yourself.',
    );
    should(foundLine({ ...own, lacksKey: 'none' })).match(/We found no key for it\. Enter the key yourself\.$/u);
  });
});

describe('taking it over', () => {
  it('is the one import, for Claude Code alone, and answers the login it made', async () => {
    const m = machine({ makes: 'claude-amazon-bedrock' });
    should(await takeSetup(m.client, BEDROCK)).equal('claude-amazon-bedrock');
    should(m.sent).eql([{ change: { kind: 'setup.import', include: ['claude-code'] } }]);
  });

  it('answers the new one also where the person has another login of variables', async () => {
    const m = machine({ held: ['glm', 'claude-amazon-bedrock'], makes: 'claude-amazon-bedrock-2' });
    should(await takeSetup(m.client, BEDROCK)).equal('claude-amazon-bedrock-2');
  });

  it('finds the login again where it was taken over before', async () => {
    const m = machine({ held: ['glm', 'claude-amazon-bedrock'], refuses: 'There is nothing new to import.' });
    should(await takeSetup(m.client, BEDROCK)).equal('claude-amazon-bedrock');
    const own = machine({ held: ['claude-gateway'], refuses: 'There is nothing new to import.' });
    should(await takeSetup(own.client, { name: 'gate.example.test' })).equal('claude-gateway');
  });

  it('never answers a login of something else, and hands on the machine’s own refusal', async () => {
    const gone = machine({ held: ['glm'], refuses: 'There is nothing new to import.' });
    await takeSetup(gone.client, BEDROCK).should.be.rejectedWith(/set up here already/u);
    const refused = machine({ refuses: 'This device may not change that.' });
    await takeSetup(refused.client, BEDROCK).should.be.rejectedWith('This device may not change that.');
  });
});
