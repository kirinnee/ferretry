import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { WritingSettings } from './settings.tsx';

/** Writing's app half (§2.3): the Settings › Writing tab, an editor over `writing.yaml`. */
export default implementApp(manifest, {
  build: ({ client }) => ({
    settings: { writing: () => createElement(WritingSettings, { connection: { key: manifest.id, client } }) },
  }),
});
