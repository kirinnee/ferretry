import { describe, it } from 'bun:test';
import should from 'should';
import { CloneRefusal } from '../../../daemon/lib/account/clone-parts.ts';
import { FleetCatalogRefusal } from '../../../daemon/lib/service/catalog-service.ts';
import { limitsWriteOf, readControls } from '../../../daemon/lib/service/clone-limits.ts';

const machine = {} as never;
const filesHolding = (text: string) => ({ file: async () => ({ text, etag: 'e-1' }) });

describe('what a copy reads of limits.yaml for the controls', () => {
  it('reads this machine’s switches and the version a write is made against', async () => {
    const read = await readControls(filesHolding('agentControl:\n  files: false\n'), machine);
    should(JSON.parse(read.mine).agentControl.files).equal(false);
    should(read.limits).deepEqual({ text: 'agentControl:\n  files: false\n', etag: 'e-1' });
  });

  it('refuses in words where the daemon cannot read the file, and where the file has a problem', async () => {
    const none = await readControls(undefined, machine).catch((error: unknown) => error);
    should(none).be.instanceOf(CloneRefusal);
    should(String((none as Error).message)).containEql('cannot read limits.yaml yet');
    const broken = await readControls(filesHolding('agentControl: nope\n'), machine).catch((error: unknown) => error);
    should(broken).be.instanceOf(CloneRefusal);
    should(String((broken as Error).message)).containEql('limits.yaml on this machine has a problem');
  });
});

describe('what a copy writes into limits.yaml for the controls', () => {
  const limits = { text: '# mine\nagentControl:\n  terminals: false\n', etag: 'e-1' };

  it('edits only agentControl, keeping the owner’s comments and the other switches', () => {
    should(limitsWriteOf(limits, { files: false }, 'laptop')).deepEqual({
      path: 'limits.yaml',
      text: '# mine\nagentControl:\n  terminals: false\n  files: false\n',
      etag: 'e-1',
    });
  });

  it('writes nothing when nothing was taken, nothing was read, or the switches already read that way', () => {
    should(limitsWriteOf(limits, undefined, 'laptop')).be.undefined();
    should(limitsWriteOf(limits, {}, 'laptop')).be.undefined();
    should(limitsWriteOf(undefined, { files: false }, 'laptop')).be.undefined();
    should(limitsWriteOf(limits, { terminals: false }, 'laptop')).be.undefined();
  });

  it('writes a copied "off" of the two switches that start on, on a file that says nothing', () => {
    const empty = { text: '', etag: 'e-0' };
    should(limitsWriteOf(empty, { pageScripts: false }, 'laptop')?.text).containEql('pageScripts: false');
    should(limitsWriteOf(empty, { ferretrySettings: false }, 'laptop')?.text).containEql('ferretrySettings: false');
    should(limitsWriteOf(empty, { pageScripts: true }, 'laptop')).be.undefined();
  });

  it('refuses, writing nothing, when the file cannot be edited', () => {
    should(() => limitsWriteOf({ text: 'agentControl: nope\n', etag: 'e-1' }, { files: false }, 'laptop')).throw(
      FleetCatalogRefusal,
      { message: 'limits.yaml on laptop has a problem; fix it first. Nothing was changed.' },
    );
  });
});
