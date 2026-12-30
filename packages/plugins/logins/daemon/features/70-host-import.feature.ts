import { perNeeder } from '@ferretry/kernel/manifest';
import { LOGIN_ENV_IMPORT_NEEDER, LOGINS_CONFIG } from '../../contract/index.ts';
import { LoginEnvImport, refusedEnvImport } from './host-import/env-import.ts';
import { type LoginsFeature } from './types.ts';

/**
 * The setup import's door (r9 A8): the PERSON's write (a reference to a secret goes into effect only for the owner, and is
 * otherwise held for them, as for any other editor), pinned to the disk etag read first so it never replaces what moved.
 * The setup import adds a harness's own `env` to the login its apply selected. Only Runtimes is handed a working door;
 * every other needer gets a port that refuses.
 */
export default {
  id: 'host-import',
  register: f => {
    const { config } = f.kernel;
    const envImport = new LoginEnvImport({
      files: f.files,
      look: async id => ({
        etag: await config.etag(LOGINS_CONFIG, id),
        state: config.fileState(LOGINS_CONFIG, id).state,
      }),
      untried: async id => await f.late.untried?.add(id),
      write: (id, patch, ifMatch) => config.writeAsCaller(LOGINS_CONFIG, id, { patch }, { ifMatch }),
    });
    return {
      provides: {
        loginEnvImport: perNeeder(needer => (needer.id === LOGIN_ENV_IMPORT_NEEDER ? envImport : refusedEnvImport)),
      },
    };
  },
} satisfies LoginsFeature;
