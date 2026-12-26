/**
 * The browser entry for the BROWSER PANEL when a ferret's browser could not start for want of Chrome, over FAKE data (no daemon):
 * the REAL `RemoteBrowserPane` with a transport that refuses with the daemon's code. Every name is made up.
 *   ?theme=<style>-<mode>   ?case=may  (this device may install)  ?case=limited  (it may not)  ?case=old  (an older daemon: launch_failed)
 */
import { createRoot } from 'react-dom/client';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { RemoteBrowserPane } from '../../../../app/features/browser/remote-browser-pane.tsx';

const params = new URLSearchParams(window.location.search);
{
  const [style = 'studio', mode = 'light'] = (params.get('theme') ?? 'studio-light').split('-');
  const root = document.documentElement;
  root.dataset.style = style;
  root.dataset.palette = 'geist';
  root.dataset.mode = mode;
  root.dataset.theme = `geist-${mode}`;
}
const scene = params.get('case') ?? 'may';
const SENTENCE =
  'Chrome is not installed on this machine: open Settings, Computer tools (it installs Chrome for you, or shows the line to run), or run `sudo apt-get install -y chromium`, or set FY_CHROME_BIN to the path of a Chrome or Chromium program named one of "chrome", "chromium".';
const configure = scene !== 'limited';
const client = {
  feed: { isLive: () => false, subscribeLive: () => () => undefined },
  call: async (route: string) =>
    route === 'GET /v1/grants'
      ? {
          capabilities: [
            {
              capability: 'fleet',
              use: true,
              useRefusal: 'granted',
              configure,
              configureRefusal: configure ? 'granted' : 'not-granted',
            },
          ],
        }
      : undefined,
  subscribe: () => () => undefined,
} as unknown as PluginClient;
const daemon = { daemonId: 'fy_daemon_studio', client };
const scope = { daemonId: 'fy_daemon_studio', sessionId: 'willow' };
const refuse = Object.assign(new Error(SENTENCE), { status: 503, code: scene === 'old' ? 'launch_failed' : 'no_chrome' });
const transport = {
  readStatus: async () => {
    throw refuse;
  },
  runAction: async () => {
    throw refuse;
  },
};
const host = document.getElementById('root') as HTMLElement;
createRoot(host).render(
  <div style={{ height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column' }} data-scene-ready="">
    <RemoteBrowserPane daemon={daemon} scope={scope} transport={transport} schedule={() => () => undefined} />
  </div>,
);
