import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import { I18nProvider } from './lib/i18n';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>,
);

if ('serviceWorker' in navigator) {
  // Remove stale service workers from older builds, but keep ours (sw.js).
  navigator.serviceWorker.getRegistrations().then(function(registrations) {
    for (const registration of registrations) {
      if (registration.active?.scriptURL?.endsWith('/sw.js')) continue;
      registration.unregister().then(function(boolean) {
        console.log('Stale service worker unregistered.', boolean);
      });
    }
  });
}
