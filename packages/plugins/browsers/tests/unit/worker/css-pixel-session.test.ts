import { describe, it } from 'bun:test';
import should from 'should';
import { cssPixelSession } from '../../../daemon/worker/css-pixel-session.ts';

type Call = { readonly method: string; readonly params: Readonly<Record<string, unknown>> | undefined };

function recorder(): {
  readonly calls: Call[];
  readonly session: { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> };
} {
  const calls: Call[] = [];
  return {
    calls,
    session: {
      send: async (method, params) => {
        calls.push({ method, params });
        return { data: 'x' };
      },
    },
  };
}

describe('the css-pixel DevTools session', () => {
  it('should hand a clipped screenshot back at CSS size by dividing the clip scale by the page scale', async () => {
    // Arrange
    const { calls, session } = recorder();
    const css = cssPixelSession(session, 2);

    // Act
    await css.send('Page.captureScreenshot', { format: 'png', clip: { x: 1, y: 2, width: 30, height: 40, scale: 1 } });
    await css.send('Page.captureScreenshot', { format: 'png', clip: { x: 1, y: 2, width: 30, height: 40 } });

    // Assert
    should(calls[0]?.params).deepEqual({ format: 'png', clip: { x: 1, y: 2, width: 30, height: 40, scale: 0.5 } });
    should(calls[1]?.params).deepEqual({ format: 'png', clip: { x: 1, y: 2, width: 30, height: 40, scale: 0.5 } });
  });

  it('should pass every other call, and every call at scale 1, through untouched', async () => {
    // Arrange
    const { calls, session } = recorder();

    // Act
    await cssPixelSession(session, 3).send('Page.getLayoutMetrics');
    await cssPixelSession(session, 3).send('Page.captureScreenshot', { format: 'png' });
    const plain = cssPixelSession(session, 1);
    await plain.send('Page.captureScreenshot', { clip: { x: 0, y: 0, width: 5, height: 5, scale: 1 } });

    // Assert
    should(calls[0]).deepEqual({ method: 'Page.getLayoutMetrics', params: undefined });
    should(calls[1]?.params).deepEqual({ format: 'png' });
    should(calls[2]?.params).deepEqual({ clip: { x: 0, y: 0, width: 5, height: 5, scale: 1 } });
    should(plain).equal(session);
  });
});
