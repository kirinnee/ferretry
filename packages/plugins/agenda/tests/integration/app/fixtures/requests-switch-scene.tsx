/**
 * THE REQUESTS SWITCH over the REAL settings view (`NotificationFilterSettingsView`), and a DRAWING of the lock-screen stack line (not a
 * real notification: a browser draws those itself).
 *   ?theme=watercolour-light|watercolour-dark
 *   ?case=settings   the six switches, all on
 *   ?case=off        Requests switched off by an own press
 *   ?case=stack      the drawing of "<machine> · 3 requests wait" beside a plain single line
 */
import { LivingBackground } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NotificationFilterSettingsView } from '../../../../app/features/settings/notification-filter-settings.tsx';
import {
  DEFAULT_NOTIFICATION_FILTER_PREFERENCES,
  type DeviceNotificationFilterPreferences,
} from '../../../../app/lib/notification-filter.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'settings';

function Settings({ off }: { readonly off: boolean }): ReactNode {
  const [preferences, setPreferences] = useState<DeviceNotificationFilterPreferences>({
    ...DEFAULT_NOTIFICATION_FILTER_PREFERENCES,
    categories: { ...DEFAULT_NOTIFICATION_FILTER_PREFERENCES.categories, requests: !off },
  });
  return (
    <div style={{ padding: 16, display: 'grid', gap: 12 }} data-scene-settings="">
      <h1 style={{ margin: 0, fontSize: 18 }}>Notifications</h1>
      <NotificationFilterSettingsView
        preferences={preferences}
        onCategoryChange={(category, next) =>
          setPreferences(old => ({ ...old, categories: { ...old.categories, [category]: next } }))
        }
        onQuietHoursChange={patch => setPreferences(old => ({ ...old, quietHours: { ...old.quietHours, ...patch } }))}
      />
    </div>
  );
}

const Line = ({ title, body }: { readonly title: string; readonly body: string }): ReactNode => (
  <div
    style={{
      background: 'rgba(40,40,48,0.88)',
      color: '#fff',
      borderRadius: 18,
      padding: '12px 14px',
      font: '15px/1.35 system-ui, sans-serif',
    }}
  >
    <div style={{ fontWeight: 600 }}>{title}</div>
    <div style={{ opacity: 0.8 }}>{body}</div>
  </div>
);

function Stack(): ReactNode {
  return (
    <div style={{ padding: 16, display: 'grid', gap: 10 }} data-scene-stack="">
      <p style={{ margin: 0, fontSize: 13 }}>A drawing of the lock screen: a number and no name.</p>
      <Line title="Work laptop · A ferret needs your approval" body="Tap to open it in Ferretry." />
      <p style={{ margin: 0, fontSize: 13 }}>…and with two or more open Requests of that machine:</p>
      <Line title="Work laptop · 3 requests wait" body="Tap to open the oldest one." />
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      {scene === 'stack' ? <Stack /> : <Settings off={scene === 'off'} />}
    </div>,
  );
