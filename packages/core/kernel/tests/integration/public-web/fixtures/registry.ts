import { definePlugin, implementDaemon } from '../../../../manifest/index.ts';
import { proveTwoListeners } from './two-listeners.ts';

/** Test-build registry only: the shipped fyd entry and --check harness run the real adapter selftest. */
export const daemonImplementations = [
  implementDaemon(
    definePlugin({
      id: 'registry',
      title: 'Registry pinning fixture',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      selftest: ['public-web-pinning'],
    }),
    {
      build: () => ({}),
      selftest: {
        'public-web-pinning': {
          label: 'pubweb',
          run: async environment => await proveTwoListeners(environment.tempDir),
        },
      },
    },
  ),
];
