import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthProvider';
import { Spinner } from './components/ui';
import { ServerLinkDialog } from './components/ServerLinkDialog';
import { InstallBanner } from './components/InstallBanner';
import { DeviceNotificationBridge } from './notifications/DeviceNotificationBridge';

// Seiten und der E2EE-Kontext werden erst mit ihrer Route geladen: Login/Register
// bleiben so frei von Chat-, Call- und Krypto-Modulen.
const ChatPage = lazy(() => import('./pages/Chat').then((module) => ({ default: module.ChatPage })));
const HomePage = lazy(() => import('./pages/Home').then((module) => ({ default: module.HomePage })));
const LoginPage = lazy(() =>
  import('./pages/Login').then((module) => ({ default: module.LoginPage })),
);
const RegisterPage = lazy(() =>
  import('./pages/Register').then((module) => ({ default: module.RegisterPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/Settings').then((module) => ({ default: module.SettingsPage })),
);
const JoinPage = lazy(() => import('./pages/Join').then((module) => ({ default: module.JoinPage })));
const E2EEProvider = lazy(() =>
  import('./e2ee/E2EEProvider').then((module) => ({ default: module.E2EEProvider })),
);
const AutoLockGate = lazy(() =>
  import('./components/AutoLockGate').then((module) => ({ default: module.AutoLockGate })),
);

function RouteFallback(): ReactNode {
  return (
    <div className="flex h-full items-center justify-center bg-nx-bg text-nx-muted">
      <Spinner />
    </div>
  );
}

function Guard({ children }: { children: ReactNode }): ReactNode {
  const { status } = useAuth();
  if (status === 'loading') return <RouteFallback />;
  if (status === 'unauthenticated') return <Navigate to="/login" replace />;
  return children;
}

function PublicOnly({ children }: { children: ReactNode }): ReactNode {
  const { status } = useAuth();
  if (status === 'authenticated') return <Navigate to="/" replace />;
  return children;
}

export function App(): ReactNode {
  const { status } = useAuth();
  const providerWasMounted = useRef(false);

  // Ist eine Session vorhanden, liegt der E2EE-Provider über den Routen und
  // bleibt beim Navigieren gemountet. Beim Logout verlässt er den Baum, ohne
  // seinen eigenen Lock-Effekt auszuführen; deshalb werden die In-Memory-
  // Schlüssel hier beim Übergang zu `unauthenticated` verworfen.
  useEffect(() => {
    if (status === 'authenticated') {
      providerWasMounted.current = true;
      return;
    }
    if (status !== 'unauthenticated' || !providerWasMounted.current) return;
    providerWasMounted.current = false;
    void import('./lib/e2ee')
      .then((module) => module.lockE2EE())
      .catch(() => undefined);
  }, [status]);

  const routes = (
    <Routes>
      <Route
        path="/login"
        element={
          <PublicOnly>
            <LoginPage />
          </PublicOnly>
        }
      />
      <Route
        path="/register"
        element={
          <PublicOnly>
            <RegisterPage />
          </PublicOnly>
        }
      />
      <Route
        path="/"
        element={
          <Guard>
            <ChatPage />
          </Guard>
        }
      />
      <Route
        path="/directory"
        element={
          <Guard>
            <HomePage />
          </Guard>
        }
      />
      <Route
        path="/settings"
        element={
          <Guard>
            <SettingsPage />
          </Guard>
        }
      />
      <Route
        path="/join/:code"
        element={
          <Guard>
            <JoinPage />
          </Guard>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );

  return (
    <>
      <DeviceNotificationBridge />
      <ServerLinkDialog />
      <InstallBanner />
      {status === 'authenticated' ? (
        <Suspense fallback={<RouteFallback />}>
          <E2EEProvider>
            <Suspense fallback={null}>
              <AutoLockGate />
            </Suspense>
            {routes}
          </E2EEProvider>
        </Suspense>
      ) : (
        routes
      )}
    </>
  );
}
