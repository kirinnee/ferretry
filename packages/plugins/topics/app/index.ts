import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Topics' app half: nothing drawn yet (the topic page is still Agenda's; it moves last). */
export default implementApp(manifest, { build: () => ({}) });
