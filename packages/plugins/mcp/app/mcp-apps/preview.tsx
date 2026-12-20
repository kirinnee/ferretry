import { useEffect, useRef, useState } from 'react';

/** The chat's own sealed shell, without a bridge, data, daemon client or any handling of app requests. */
export function McpScreenPreview({ html, name }: { readonly html: string; readonly name: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const frame = ref.current;
    if (frame === null) return;
    let port: MessagePort | undefined;
    let loads = 0;
    let closed = false;
    const stop = () => {
      closed = true;
      port?.close();
      setEnded(true);
    };
    // No third-party code exists before the port is offered; only later loads can be its navigation.
    const loaded = () => {
      if (++loads > 1 && port !== undefined) stop();
    };
    const ready = (event: MessageEvent) => {
      if (closed || port !== undefined || event.source !== frame.contentWindow || event.data?.kind !== 'shell-ready')
        return;
      const channel = new MessageChannel();
      port = channel.port1;
      const opened = port;
      const theme = document.documentElement.dataset.theme?.includes('dark') ? 'dark' : 'light';
      // The SDK waits for initialize before drawing. Answer only with a static empty host; no data or effects leave here.
      opened.onmessage = event => {
        const message = event.data?.kind === 'rpc' ? event.data.message : undefined;
        if (message?.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof message.id)) return;
        const result =
          message.method === 'ui/initialize'
            ? {
                protocolVersion: '2026-01-26',
                hostInfo: { name: 'ferretry-preview', version: '1' },
                hostCapabilities: {},
                hostContext: {
                  theme,
                  displayMode: 'inline',
                  availableDisplayModes: ['inline'],
                  platform: 'web',
                  locale: 'en',
                  containerDimensions: { maxHeight: 240 },
                },
              }
            : undefined;
        opened.postMessage({
          kind: 'rpc',
          message: {
            jsonrpc: '2.0',
            id: message.id,
            ...(result === undefined
              ? { error: { code: -32000, message: 'Previews have no data, tools, links or messages.' } }
              : { result }),
          },
        });
      };
      frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channel.port2]);
      port.postMessage({
        kind: 'render-app',
        source: html,
        scheme: theme,
      });
    };
    window.addEventListener('message', ready);
    frame.addEventListener('load', loaded);
    frame.src = '/mcp-app.html';
    const timeout = window.setTimeout(stop, 20_000);
    return () => {
      closed = true;
      window.clearTimeout(timeout);
      port?.close();
      window.removeEventListener('message', ready);
      frame.removeEventListener('load', loaded);
    };
  }, [html]);
  if (ended)
    return (
      <p className="m-0 text-meta text-muted" role="status">
        Preview ended. The full text is below.
      </p>
    );
  return (
    <iframe
      ref={ref}
      title={`Preview of ${name}`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="w-full border-0"
      style={{ height: '240px' }}
      data-mcp-screen-preview=""
    />
  );
}
