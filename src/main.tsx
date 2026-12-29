import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { registerServiceWorker } from './utils/swRegistration';

// Recover once with a cooldown guard if a stale tab requests an outdated bundle chunk after rebuild
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  try {
    const key = 'caldas_preload_reload_ts';
    const lastTs = Number(window.sessionStorage.getItem(key) || '0');
    const now = Date.now();
    if (!Number.isFinite(lastTs) || now - lastTs > 30_000) {
      window.sessionStorage.setItem(key, String(now));
      window.location.reload();
    }
  } catch {
    // ignore storage errors
  }
});

// Detect Google Maps Platform authentication/billing or tile quota errors early
(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};
const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};

// Register persistent local-cache Service Worker to avoid repeated HTTP requests and 429 limits
registerServiceWorker();

createRoot(document.getElementById('root')!).render(<App />);
