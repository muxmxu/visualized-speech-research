import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import 'dockview/dist/styles/dockview.css';
import './styles.css';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { createRoot } from 'react-dom/client';
import { ApiError, json } from './api/client';
import { Listening } from './listening/Listening';

const element = document.getElementById('root');
if (element === null) throw new Error('Root element not found');
const root = createRoot(element);

// Another link to the same service only changes the fragment, which does not reload by itself.
const reloadOnNewLink = () => window.addEventListener('hashchange', () => location.reload());

async function start({ share }: { share?: boolean }) {
  if (share) {
    reloadOnNewLink();
    root.render(<Listening initial={new URLSearchParams(location.hash.slice(1)).get('listen') ?? ''} visible />);
    return;
  }
  // Loaded on demand so that the shared listening page does not download the workbench.
  const { default: App } = await import('./App');
  root.render(<MantineProvider defaultColorScheme="dark" theme={{ defaultRadius: 0 }}><Notifications /><App /></MantineProvider>);
}

void json<{ share?: boolean }>('/ping').then(start, (error: unknown) => {
  if (!(error instanceof ApiError) || error.status !== 401) throw error;
  reloadOnNewLink();
  root.render(<p role="alert">链接无效或已失效，请重新打开完整链接。 Invalid or expired link.</p>);
});
