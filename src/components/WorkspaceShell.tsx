import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import { DEMO_PERSONAS } from '../services/demoStore';
import { scrollToTop } from '../utils/scroll';
import { AccountMenu } from './AccountMenu';
import { ClassManageView } from './ClassManageView';
import { HomeView } from './HomeView';
import { QrKioskPanel } from './QrKioskPanel';

type ShellView = 'home' | 'manage' | 'qr';

export function WorkspaceShell() {
  const {
    isDemoMode,
    demoPersonaId,
    switchDemoPersona,
    user,
    activeGroup,
    setActiveGroupId,
    isOwner,
    launchOneTapQr,
  } = useClub();

  const [view, setView] = useState<ShellView>('home');
  const [qrReturnView, setQrReturnView] = useState<'home' | 'manage'>('home');
  const mountedRef = useRef(false);

  // Return cleanly to Home when switching accounts or demo personas
  useEffect(() => {
    setView('home');
  }, [user?.uid, demoPersonaId]);

  // Guard owner-only views if ownership was transferred or revoked
  useEffect(() => {
    if ((view === 'manage' || view === 'qr') && activeGroup && !isOwner) {
      setView('home');
    }
  }, [view, activeGroup, isOwner]);

  // Smoothly scroll back to top whenever navigating between pages/views
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    scrollToTop();
  }, [view, activeGroup?.groupId, demoPersonaId]);

  const handleOneTapQr = async (groupId: string) => {
    const returnTarget = view === 'manage' ? 'manage' : 'home';
    await launchOneTapQr(groupId);
    setQrReturnView(returnTarget);
    setView('qr');
  };

  const handleOpenManage = (groupId: string) => {
    setActiveGroupId(groupId);
    setView('manage');
  };

  return (
    <div className="oa-page">
      {/* Top Bar: Transparent header, brand + optional context + icon-only account menu */}
      <header className="oa-topbar relative z-30 shrink-0">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setView('home')}
            className="oa-brand text-2xl whitespace-nowrap shrink-0 hover:text-[color:var(--leaf)] transition-colors"
          >
            OneAttend
          </button>

          {view !== 'home' && activeGroup && (
            <nav
              aria-label="現在位置"
              className="hidden md:flex items-center gap-2 text-xs text-[color:var(--moss)] min-w-0"
            >
              <span className="font-medium text-[color:var(--ink)] truncate max-w-[220px]">
                {activeGroup.name}
              </span>
              <span aria-hidden="true">/</span>
              <span className="whitespace-nowrap shrink-0 text-[color:var(--leaf)] font-semibold">
                {view === 'qr' ? 'QR受付' : '管理'}
              </span>
            </nav>
          )}

          <AccountMenu />
        </div>
      </header>

      {/* Demo Persona Switcher Toolbar (only in Demo Mode, outside header brand) */}
      {isDemoMode && (
        <div className="relative z-10 border-y border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[color:var(--moss)] font-medium">
              デモ体験モード（役割切替）
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="デモアカウント切替">
              {DEMO_PERSONAS.map((p) => {
                const active = demoPersonaId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => switchDemoPersona(p.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[color:var(--ink)] text-[color:var(--lime)] font-semibold'
                        : 'bg-white/80 text-[color:var(--ink)] border border-[color:color-mix(in_srgb,var(--ink)_16%,transparent)] hover:bg-white'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="relative z-10 flex-1 w-full px-4 sm:px-6 py-5 sm:py-6 min-w-0">
        <AnimatePresence mode="wait" initial={false}>
          {view === 'home' && (
            <motion.div
              key="view-home"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              <HomeView
                onOneTapQr={handleOneTapQr}
                onOpenManage={handleOpenManage}
              />
            </motion.div>
          )}

          {view === 'manage' && activeGroup && isOwner && (
            <motion.div
              key={`view-manage-${activeGroup.groupId}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              <ClassManageView
                onBackHome={() => setView('home')}
                onOneTapQr={handleOneTapQr}
              />
            </motion.div>
          )}

          {view === 'qr' && activeGroup && isOwner && (
            <motion.div
              key={`view-qr-${activeGroup.groupId}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              <QrKioskPanel
                onBack={() => setView(qrReturnView)}
                onOpenManage={() => setView('manage')}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
