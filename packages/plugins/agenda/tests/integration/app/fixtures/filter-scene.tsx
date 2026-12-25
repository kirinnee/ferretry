import { createRoot } from 'react-dom/client';
import '../../../../app/features/settings/notification-tiles.css';
import { NotificationFilterSettingsView } from '../../../../app/features/settings/notification-filter-settings.tsx';
import { DEFAULT_NOTIFICATION_FILTER_PREFERENCES } from '../../../../app/lib/notification-filter.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const { categories, ...rest } = DEFAULT_NOTIFICATION_FILTER_PREFERENCES;
const nothing = () => undefined;
const root = document.createElement('div');
document.body.append(root);
createRoot(root).render(
  <main style={{ padding: 16 }}>
    <NotificationFilterSettingsView
      onCategoryChange={nothing}
      onQuietHoursChange={nothing}
      preferences={{ ...rest, categories: { ...categories, 'needs-you': false } }}
    />
  </main>,
);
