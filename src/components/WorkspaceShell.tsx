import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, QrCode, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import { DEMO_PERSONAS } from '../services/demoStore';
import {
  formatTimeHHMM,
  getDefaultLateTimeInput,
  parseLateTimeInputToMs,
} from '../utils/attendanceLogic';
import { scrollToTop } from '../utils/scroll';
import { AccountMenu } from './AccountMenu';
import { ClassManageView } from './ClassManageView';
import { HomeView } from './HomeView';
import { QrKioskPanel } from './QrKioskPanel';

type ShellView = 'home' | 'manage' | 'qr';

interface PendingQrTarget {
  groupId: string;
  returnView: 'home' | 'manage';
}

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
const QUICK_LATE_OFFSETS = [5, 10, 15, 30] as const;

export function WorkspaceShell() {
  const {
    isDemoMode,
    demoPersonaId,
    switchDemoPersona,
    user,
    groups,
    activeGroup,
    sessions,
    activeSessionByGroup,
    setActiveGroupId,
    canManage,
    launchOneTapQr,
  } = useClub();

  const [view, setView] = useState<ShellView>('home');
  const [qrReturnView, setQrReturnView] = useState<'home' | 'manage'>('home');
  const mountedRef = useRef(false);

  // Pre-QR late cutoff setup dialog state
  const [pendingQrTarget, setPendingQrTarget] = useState<PendingQrTarget | null>(null);
  const [lateTimeInput, setLateTimeInput] = useState(() => getDefaultLateTimeInput(15));
  const [enableLateCutoff, setEnableLateCutoff] = useState(true);
  const [sessionTitleInput, setSessionTitleInput] = useState('');
  const [dialogSubmitting, setDialogSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const pendingGroup = useMemo(
    () =>
      pendingQrTarget
        ? groups.find((g) => g.groupId === pendingQrTarget.groupId) ?? null
        : null,
    [groups, pendingQrTarget],
  );
  const pendingHasActiveSession = pendingQrTarget
    ? Boolean(activeSessionByGroup[pendingQrTarget.groupId])
    : false;

  // Return cleanly to Home when switching accounts or demo personas
  useEffect(() => {
    setView('home');
    setPendingQrTarget(null);
  }, [user?.uid, demoPersonaId]);

  // Guard owner-only views if ownership was transferred or revoked
  useEffect(() => {
    if ((view === 'manage' || view === 'qr') && activeGroup && !canManage) {
      setView('home');
    }
  }, [view, activeGroup, canManage]);

  // Smoothly scroll back to top whenever navigating between pages/views
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    scrollToTop();
  }, [view, activeGroup?.groupId, demoPersonaId]);

  // Close pre-QR dialog on Escape
  useEffect(() => {
    if (!pendingQrTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dialogSubmitting) {
        setPendingQrTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingQrTarget, dialogSubmitting]);

  const handleOneTapQr = async (groupId: string) => {
    const returnTarget: 'home' | 'manage' = view === 'manage' ? 'manage' : 'home';
    const isAlreadyActive = Boolean(activeSessionByGroup[groupId]);
    const matchingActiveSession =
      activeGroup?.groupId === groupId
        ? sessions.find((s) => s.status === 'active') ?? null
        : null;

    if (matchingActiveSession) {
      if (matchingActiveSession.lateAfterMs > 0) {
        setEnableLateCutoff(true);
        setLateTimeInput(formatTimeHHMM(matchingActiveSession.lateAfterMs));
      } else {
        setEnableLateCutoff(false);
        setLateTimeInput(getDefaultLateTimeInput(15));
      }
      setSessionTitleInput(matchingActiveSession.title);
    } else {
      const now = new Date();
      setEnableLateCutoff(true);
      setLateTimeInput(getDefaultLateTimeInput(15, now));
      setSessionTitleInput(
        isAlreadyActive ? '' : `出席受付 (${now.getMonth() + 1}/${now.getDate()})`,
      );
    }

    setDialogError(null);
    setPendingQrTarget({ groupId, returnView: returnTarget });
  };

  const handleConfirmLaunchQr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingQrTarget) return;
    setDialogError(null);

    let lateAfterMs = 0;
    if (enableLateCutoff) {
      lateAfterMs = parseLateTimeInputToMs(lateTimeInput);
      if (lateAfterMs === 0) {
        setDialogError('有効な遅刻判定時刻（HH:MM）を入力してください。');
        return;
      }
    }

    setDialogSubmitting(true);
    try {
      const trimmedTitle = sessionTitleInput.trim();
      await launchOneTapQr(pendingQrTarget.groupId, {
        title: trimmedTitle || undefined,
        lateAfterMs,
      });
      setQrReturnView(pendingQrTarget.returnView);
      setPendingQrTarget(null);
      setView('qr');
    } catch (err) {
      setDialogError(
        err instanceof Error ? err.message : 'QR受付の準備に失敗しました。',
      );
    } finally {
      setDialogSubmitting(false);
    }
  };

  const handleOpenManage = (groupId: string) => {
    setActiveGroupId(groupId);
    setView('manage');
  };

  return (
    <div
      className={`oa-page ${
        view === 'qr' ? 'h-dvh overflow-hidden' : ''
      }`}
    >
      {/* Top Bar: Transparent header, brand + optional context + icon-only account menu */}
      <header className="oa-topbar relative z-30 shrink-0">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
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
      <main
        className={`relative z-10 flex-1 w-full px-4 sm:px-6 min-w-0 ${
          view === 'qr'
            ? 'py-2.5 sm:py-3 flex flex-col min-h-0'
            : 'py-3 sm:py-4'
        }`}
      >
        <AnimatePresence mode="wait" initial={false}>
          {view === 'home' && (
            <motion.div
              key="view-home"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            >
              <HomeView
                onOneTapQr={handleOneTapQr}
                onOpenManage={handleOpenManage}
              />
            </motion.div>
          )}

          {view === 'manage' && activeGroup && canManage && (
            <motion.div
              key={`view-manage-${activeGroup.groupId}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            >
              <ClassManageView
                onBackHome={() => setView('home')}
                onOneTapQr={handleOneTapQr}
              />
            </motion.div>
          )}

          {view === 'qr' && activeGroup && canManage && (
            <motion.div
              key={`view-qr-${activeGroup.groupId}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="flex-1 min-h-0 flex flex-col"
            >
              <QrKioskPanel
                onBack={() => setView(qrReturnView)}
                onOpenManage={() => setView('manage')}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Pre-QR Late Cutoff Time Setup Dialog */}
      <AnimatePresence>
        {pendingQrTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 bg-[#0d1b1b]/50 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="qr-late-setup-title"
              data-testid="qr-late-setup-dialog"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-md w-full p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Clock
                    className="w-5 h-5 text-[color:var(--leaf)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <h2
                      id="qr-late-setup-title"
                      className="text-base font-bold text-[color:var(--ink)]"
                    >
                      遅刻判定の時刻を設定
                    </h2>
                    <p className="text-xs text-[color:var(--moss)] mt-0.5 truncate">
                      {pendingGroup?.name ?? 'クラス'}
                      {pendingHasActiveSession
                        ? ' · 受付中セッションの時刻を更新して表示'
                        : ' · QR表示前の受付設定'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="閉じる"
                  disabled={dialogSubmitting}
                  onClick={() => setPendingQrTarget(null)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {dialogError && (
                <div role="alert" className="oa-banner-error p-3 text-xs">
                  {dialogError}
                </div>
              )}

              <form onSubmit={handleConfirmLaunchQr} className="space-y-4">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="qr-dialog-late-time"
                      className="text-xs font-semibold text-[color:var(--moss)]"
                    >
                      遅刻になる時刻
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs text-[color:var(--moss)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        data-testid="qr-dialog-no-late"
                        checked={!enableLateCutoff}
                        onChange={(e) => setEnableLateCutoff(!e.target.checked)}
                        className="rounded border-[color:var(--leaf)] text-[color:var(--leaf)]"
                      />
                      <span>遅刻判定なし</span>
                    </label>
                  </div>

                  <input
                    id="qr-dialog-late-time"
                    data-testid="qr-dialog-late-time"
                    type="time"
                    disabled={!enableLateCutoff}
                    value={lateTimeInput}
                    onChange={(e) => setLateTimeInput(e.target.value)}
                    className="w-full px-4 py-2.5 text-xl font-mono font-semibold tabular-nums disabled:opacity-45"
                  />

                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="現在時刻からのクイック設定">
                    {QUICK_LATE_OFFSETS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => {
                          setEnableLateCutoff(true);
                          setLateTimeInput(getDefaultLateTimeInput(mins));
                        }}
                        className="oa-btn-secondary px-2.5 py-1 text-xs font-mono tabular-nums whitespace-nowrap"
                      >
                        +{mins}分
                      </button>
                    ))}
                  </div>

                  <p className="text-xs text-[color:var(--moss)] leading-relaxed">
                    設定した時刻を過ぎると、QR画面右側のデジタル時計が赤色に変わり、以降のスキャンは遅刻として記録されます。
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="qr-dialog-title"
                    className="block text-xs font-semibold text-[color:var(--moss)] mb-1"
                  >
                    活動名（任意）
                  </label>
                  <input
                    id="qr-dialog-title"
                    type="text"
                    maxLength={80}
                    value={sessionTitleInput}
                    onChange={(e) => setSessionTitleInput(e.target.value)}
                    placeholder={
                      pendingHasActiveSession
                        ? '変更しない場合は空欄'
                        : '例: 放課後練習'
                    }
                    className="w-full px-3.5 py-2 text-sm"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={dialogSubmitting}
                    onClick={() => setPendingQrTarget(null)}
                    className="oa-btn-secondary px-4 py-2 text-xs whitespace-nowrap"
                  >
                    キャンセル
                  </button>
                  <button
                    type="submit"
                    disabled={dialogSubmitting}
                    data-testid="qr-dialog-submit"
                    className="oa-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs whitespace-nowrap"
                  >
                    <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{dialogSubmitting ? '準備中...' : 'QRコードを表示する'}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
