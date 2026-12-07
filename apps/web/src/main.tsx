import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { App } from './App';
import { AuthProvider } from './auth/AuthProvider';
import { ServerSetupGate } from './components/ServerSetupGate';
import { I18nProvider } from './i18n/I18nProvider';
import { initAppearance } from './lib/appearance';
import { isTauriRuntime } from './lib/client';
import { installServerDeepLinkHandler } from './lib/deep-link';
import { registerServiceWorker } from './lib/pwa';
import { resolveRouterKind } from './lib/router';
import './index.css';

const container = document.getElementById('root');
if (!container) throw new Error('#root fehlt in index.html');

// Theme/Akzent/Dichte vor dem ersten Render anwenden (Double-Check zum
// Inline-Skript in index.html; deckt Tests und Tauri-Startwege ab).
initAppearance();

// Tauri-Release lädt statische Assets ohne SPA-Fallback → HashRouter,
// damit ein Reload auf /settings nicht 404/leer endet.
const Router = resolveRouterKind(isTauriRuntime()) === 'hash' ? HashRouter : BrowserRouter;

// Deep-Link `nexus://server?url=…`: nur in Tauri; die Shell sendet die URL als
// Event. Der Handler legt sie nur als Vorschlag ab — die UI bestätigt.
if (isTauriRuntime()) {
  void installServerDeepLinkHandler().catch(() => undefined);
}

createRoot(container).render(
  <StrictMode>
    <Router>
      <I18nProvider>
        <ServerSetupGate>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ServerSetupGate>
      </I18nProvider>
    </Router>
  </StrictMode>,
);

// PWA: Service Worker nur im Production-Build (nicht in Dev/Tauri).
registerServiceWorker();
