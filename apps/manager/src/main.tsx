import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PreferencesProvider, applyPreferences, loadPreferences } from './lib/preferences';
import './index.css';

const container = document.getElementById('root');
if (!container) throw new Error('#root fehlt in index.html');

// Vor dem ersten Render anwenden, damit Theme/Dichte nicht aufblitzen.
applyPreferences(loadPreferences());

createRoot(container).render(
  <StrictMode>
    <PreferencesProvider>
      <App />
    </PreferencesProvider>
  </StrictMode>,
);
