import { Navigate, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from './auth/AuthProvider';
import { ChatPage } from './pages/Chat';
import { HomePage } from './pages/Home';
import { LoginPage } from './pages/Login';
import { RegisterPage } from './pages/Register';
import { SettingsPage } from './pages/Settings';
import { Spinner } from './components/ui';
import { ServerLinkDialog } from './components/ServerLinkDialog';
import { InstallBanner } from './components/InstallBanner';

function Guard({ children }: { children: ReactNode }): ReactNode {
  const { status } = useAuth();
  if (status === 'loading') {
    return (
      <div className="flex h-full items-center justify-center text-zinc-400">
        <Spinner />
      </div>
    );
  }
  if (status === 'unauthenticated') return <Navigate to="/login" replace />;
  return children;
}

function PublicOnly({ children }: { children: ReactNode }): ReactNode {
  const { status } = useAuth();
  if (status === 'authenticated') return <Navigate to="/" replace />;
  return children;
}

export function App(): ReactNode {
  return (
    <>
      <ServerLinkDialog />
      <InstallBanner />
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
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
