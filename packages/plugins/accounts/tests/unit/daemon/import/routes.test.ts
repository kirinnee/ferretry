import { describe, it } from 'bun:test';
import { STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { ApiRequest, ApiResponse, CallContext, FerretId } from '@ferretry/kernel/contract';
import { owner, testArrival } from '@ferretry/kernel/testing';
import should from 'should';
import { IMPORT_MAX_BYTES } from '../../../../contract/routes/index.ts';
import { AccountImports } from '../../../../daemon/lib/import/stages.ts';
import { importRoutes } from '../../../../daemon/routes/imports.ts';
import { AccountDirectory, LoginStoreLock } from '../lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from '../support.ts';

/** The import routes as the spine hands them a call: who asks, what the body says, and which proofs were taken. */

const FILE = ['name,url,username,password', 'GitHub,github.com,octo,pw-github-1234'].join('\n');
const stageBody = (text: string): string => JSON.stringify({ text });
type Standing = ReturnType<typeof ownerStanding>;

function routes() {
  const directory = new AccountDirectory(
    new MemoryLoginIndex(),
    new MemorySecretDocuments(),
    new FakeSecretCipher(),
    CLOCK,
    {
      lock: new LoginStoreLock(),
    },
  );
  return {
    directory,
    routes: importRoutes(new AccountImports({ directory, clock: { now: () => 1 }, schedule: () => () => {} })),
  };
}

const callOf = (standing: Standing, body: string, params: Record<string, string> = {}): CallContext => {
  const request: ApiRequest = {
    method: 'POST',
    path: '/',
    query: new Map(),
    headers: new Map(),
    arrival: testArrival(owner()),
    text: async (limit?: number) => {
      if (limit !== undefined && body.length > limit) throw new Error('too large');
      return body;
    },
  };
  return { request, params: new Map(Object.entries(params)), ...standing } as CallContext;
};

const json = (response: ApiResponse) => JSON.parse(String(response.body)) as Record<string, unknown>;

/** A governed device that holds a proof for exactly `bound` (or none). */
const governedDevice = (bound?: () => string | undefined) =>
  ({
    ...deviceStanding('phone-1'),
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: ((act: unknown, subject: unknown) => act === 'import-accounts' && subject === bound?.()) as never,
  }) as unknown as Standing;

describe('the import routes', () => {
  it('should refuse a ferret before reading the body, on every route', async () => {
    const { routes: table } = routes();
    const ferret = ferretStanding('F1' as FerretId);
    let read = false;
    const call = {
      ...callOf(ferret, stageBody(FILE)),
      request: {
        ...callOf(ferret, stageBody(FILE)).request,
        text: async () => {
          read = true;
          return stageBody(FILE);
        },
      },
    } as CallContext;
    for (const route of [
      table['POST /v1/accounts/imports'],
      table['GET /v1/accounts/imports'],
      table['DELETE /v1/accounts/imports/:id'],
      table['POST /v1/accounts/imports/:id/commit'],
    ])
      await should(route(call)).be.rejectedWith({ status: 403 });
    should(read).be.false();
  });

  it('should stage a file and answer a preview with no secret in it', async () => {
    const { routes: table } = routes();
    const staged = await table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody(FILE)));
    should(staged.status).equal(201);
    should(String(staged.body)).not.containEql('pw-github-1234');
    should(json(staged)).match({ format: 'chrome', rows: [{ name: 'GitHub', host: 'github.com', hasPassword: true }] });
    const listed = await table['GET /v1/accounts/imports'](callOf(ownerStanding(), ''));
    should((json(listed).imports as unknown[]).length).equal(1);
  });

  it('should refuse a file over the size cap and an unknown format in words', async () => {
    const { routes: table } = routes();
    await should(
      table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody('x'.repeat(IMPORT_MAX_BYTES + 1)))),
    ).be.rejectedWith({ status: 413 });
    await should(table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody('a,b\n1,2')))).be.rejectedWith({
      status: 400,
      code: 'unknown_import_format',
    });
  });

  it('should demand a passkey bound to the selection from a governed device, and save with it', async () => {
    const { routes: table, directory } = routes();
    const staged = json(await table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody(FILE))));
    const id = staged.id as string;
    const body = JSON.stringify({ items: [{ row: 0 }], seeds: false });
    let bound: string | undefined;
    const device = governedDevice(() => bound);
    const asked = await table['POST /v1/accounts/imports/:id/commit'](callOf(device, body, { id }));
    should(asked.status).equal(403);
    const demand = json(asked) as { code: string; demand: { act: string; subject: string } };
    should(demand.code).equal(STEP_UP_REQUIRED_CODE);
    should(demand.demand.act).equal('import-accounts');
    should(demand.demand.subject).match(/^imp_[0-9a-f]{64}$/u);
    should((await directory.list()).accounts).eql([]);
    // The proof taken for this one selection is what saves it.
    bound = demand.demand.subject;
    const other = JSON.stringify({ items: [{ row: 0 }], seeds: true });
    should((await table['POST /v1/accounts/imports/:id/commit'](callOf(device, other, { id }))).status).equal(200);
    should((await directory.list()).accounts.length).equal(1);
  });

  it('should tell the machine’s own token to finish in the app, since it holds no passkey', async () => {
    const { routes: table } = routes();
    const id = json(await table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody(FILE)))).id as string;
    const body = JSON.stringify({ items: [{ row: 0 }], seeds: false });
    const answer = await table['POST /v1/accounts/imports/:id/commit'](callOf(ownerStanding(), body, { id }));
    should(answer.status).equal(403);
    should(json(answer).error).match(/from the app on a paired device/u);
  });

  it('should cancel an import and report a repeat as nothing to cancel', async () => {
    const { routes: table } = routes();
    const id = json(await table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody(FILE)))).id as string;
    should(json(await table['DELETE /v1/accounts/imports/:id'](callOf(ownerStanding(), '', { id })))).eql({
      id,
      cancelled: true,
    });
    should(json(await table['DELETE /v1/accounts/imports/:id'](callOf(ownerStanding(), '', { id })))).eql({
      id,
      cancelled: false,
    });
    await should(
      table['POST /v1/accounts/imports/:id/commit'](
        callOf(ownerStanding(), JSON.stringify({ items: [{ row: 0 }], seeds: false }), { id }),
      ),
    ).be.rejectedWith({ status: 404, code: 'unknown_import' });
    await should(table['DELETE /v1/accounts/imports/:id'](callOf(ownerStanding(), '', { id: 'nope' }))).be.rejectedWith(
      { status: 404 },
    );
  });

  it('should flag a username with an unpaired surrogate in the first preview, the list and the commit, and save nothing', async () => {
    const { routes: table, directory } = routes();
    const file = ['name,url,username,password', 'Mail,mail.example,"oc\uD800to",pw-long-enough-1'].join('\n');
    const staged = json(await table['POST /v1/accounts/imports'](callOf(ownerStanding(), stageBody(file))));
    const id = staged.id as string;
    const rowOf = (answer: Record<string, unknown>) => (answer.rows as { problem?: string; username?: string }[])[0];
    should(rowOf(staged)?.problem).equal('username_unusable');
    const listed = json(await table['GET /v1/accounts/imports'](callOf(ownerStanding(), '')));
    should(rowOf((listed.imports as Record<string, unknown>[])[0] as Record<string, unknown>)?.problem).equal(
      'username_unusable',
    );
    // Never shown raw, and never read back as a replacement character.
    should(JSON.stringify(listed)).not.match(/\uD800|\uFFFD/u);
    await should(
      table['POST /v1/accounts/imports/:id/commit'](
        callOf(ownerStanding(), JSON.stringify({ items: [{ row: 0 }], seeds: false }), { id }),
      ),
    ).be.rejectedWith({ status: 400, code: 'invalid_import_selection' });
    should((await directory.list()).accounts).eql([]);
  });
});
