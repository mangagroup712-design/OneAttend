import { useEffect } from 'react';
import { MotionConfig } from 'motion/react';
import { ClubProvider, useClub } from './context/ClubContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { WorkspaceShell } from './components/WorkspaceShell';
import { scrollToTop } from './utils/scroll';

function AppRoot() {
  const { authReady, user } = useClub();

  useEffect(() => {
    scrollToTop();
  }, [user?.uid]);

  if (!authReady) {
    return (
      <div className="oa-page items-center justify-center p-6">
        <div className="relative z-10 text-sm text-[color:var(--moss)]">
          認証状態を確認しています...
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  return <WorkspaceShell />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <ClubProvider>
          <AppRoot />
        </ClubProvider>
      </MotionConfig>
    </ErrorBoundary>
  );
}
