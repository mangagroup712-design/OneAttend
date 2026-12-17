import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  MapPin,
  PowerOff,
  QrCode,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import {
  encodeQrPayload,
  formatClockDateJa,
  formatClockHHMMSS,
  formatTimeHHMM,
  getDefaultLateTimeInput,
  parseLateTimeInputToMs,
} from '../utils/attendanceLogic';
import { QrCodeDisplay } from './QrCodeCanvas';

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

interface QrKioskPanelProps {
  onBack?: () => void;
  onOpenManage?: () => void;
}

export function QrKioskPanel({ onBack, onOpenManage }: QrKioskPanelProps = {}) {
  const {
    activeGroup,
    sessions,
    startSession,
    rotateSessionToken,
    closeSession,
  } = useClub();

  // Fallback new-session form state (when no active session is running)
  const [title, setTitle] = useState('放課後練習');
  const [rotationSeconds, setRotationSeconds] = useState(30);
  const [enableLateCutoff, setEnableLateCutoff] = useState(true);
  const [lateTimeInput, setLateTimeInput] = useState(() => getDefaultLateTimeInput(15));
  const [requireLocation, setRequireLocation] = useState(false);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locationRadiusMeters, setLocationRadiusMeters] = useState(150);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Active QR & live digital clock state
  const [copied, setCopied] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(30);
  const [nowDate, setNowDate] = useState<Date>(() => new Date());

  // Back confirmation modal state (prompt to close session or keep running)
  const [showBackModal, setShowBackModal] = useState(false);
  const [closingSession, setClosingSession] = useState(false);

  const activeSession = useMemo(
    () => sessions.find((s) => s.status === 'active') ?? null,
    [sessions],
  );
  const activeSessionRef = React.useRef(activeSession);
  activeSessionRef.current = activeSession;

  const activeSessionId = activeSession?.sessionId ?? null;
  const activeToken = activeSession?.activeToken ?? null;
  const activeRotationSec = activeSession?.rotationSeconds ?? 30;

  // Live digital clock ticker (updates smoothly every 250ms for crisp second transitions)
  useEffect(() => {
    if (!activeSessionId) return;
    setNowDate(new Date());
    const clockTimer = window.setInterval(() => {
      setNowDate(new Date());
    }, 250);
    return () => window.clearInterval(clockTimer);
  }, [activeSessionId]);

  // Dynamic security token rotation timer
  useEffect(() => {
    if (!activeSessionId) return;
    setSecondsLeft(activeRotationSec);

    const tickTimer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          if (activeSessionRef.current) {
            void rotateSessionToken(activeSessionRef.current);
          }
          return activeRotationSec;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(tickTimer);
  }, [activeSessionId, activeToken, activeRotationSec, rotateSessionToken]);

  // Close Back confirmation popup on Escape
  useEffect(() => {
    if (!showBackModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !closingSession) {
        setShowBackModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showBackModal, closingSession]);

  const handleCaptureLocation = () => {
    if (!navigator.geolocation) {
      setError('お使いのブラウザは位置情報に対応していません。');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setRequireLocation(true);
        setError(null);
      },
      () => {
        setError('現在地を取得できませんでした。ブラウザの位置情報設定をご確認ください。');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('活動名を入力してください。');
      return;
    }
    const lateAfterMs = enableLateCutoff ? parseLateTimeInputToMs(lateTimeInput) : 0;
    if (enableLateCutoff && lateAfterMs === 0) {
      setError('有効な遅刻判定時刻（HH:MM）を入力してください。');
      return;
    }
    setStarting(true);
    try {
      await startSession({
        title,
        rotationSeconds,
        lateAfterMinutes: 0,
        lateAfterMs,
        requireLocation: requireLocation && coords !== null,
        locationLat: coords?.lat ?? 35.0,
        locationLng: coords?.lng ?? 139.0,
        locationRadiusMeters,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'セッションを開始できませんでした。');
    } finally {
      setStarting(false);
    }
  };

  const qrPayload = activeSession
    ? encodeQrPayload(activeSession.groupId, activeSession.sessionId, activeSession.activeToken)
    : '';

  const handleCopyPayload = async () => {
    if (!qrPayload) return;
    try {
      await navigator.clipboard.writeText(qrPayload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleBackButtonClick = () => {
    if (!onBack) return;
    if (activeSession) {
      setShowBackModal(true);
    } else {
      onBack();
    }
  };

  const handleCloseAndBack = async () => {
    if (!activeSession) {
      setShowBackModal(false);
      onBack?.();
      return;
    }
    setClosingSession(true);
    setError(null);
    try {
      await closeSession(activeSession.sessionId);
      setShowBackModal(false);
      onBack?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '受付の終了に失敗しました。');
      setShowBackModal(false);
    } finally {
      setClosingSession(false);
    }
  };

  const handleKeepActiveAndBack = () => {
    setShowBackModal(false);
    onBack?.();
  };

  const nowMs = nowDate.getTime();
  const hasLateCutoff = Boolean(activeSession && activeSession.lateAfterMs > 0);
  const isPastLateCutoff = Boolean(
    activeSession && activeSession.lateAfterMs > 0 && nowMs > activeSession.lateAfterMs,
  );
  const lateCutoffHHMM =
    activeSession && activeSession.lateAfterMs > 0
      ? formatTimeHHMM(activeSession.lateAfterMs)
      : '';

  const remainingText = useMemo(() => {
    if (!activeSession || activeSession.lateAfterMs <= 0) return '';
    const diffSec = Math.ceil((activeSession.lateAfterMs - nowMs) / 1000);
    if (diffSec <= 0) return '';
    if (diffSec < 60) return `遅刻判定まで あと ${diffSec} 秒`;
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `遅刻判定まで あと ${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
  }, [activeSession, nowMs]);

  return (
    <div className="flex-1 min-h-0 flex flex-col max-w-[1700px] w-full mx-auto px-2 sm:px-4">
      {activeSession ? (
        <div className="flex-1 min-h-0 flex flex-col gap-3">
          {/* Compact Single-Row Top Bar */}
          <div className="oa-surface px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              {onBack && (
                <button
                  type="button"
                  onClick={handleBackButtonClick}
                  aria-label="前の画面に戻る"
                  data-testid="qr-back-button"
                  className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  戻る
                </button>
              )}
              <div className="min-w-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <h2
                  className="text-base sm:text-lg font-medium text-[color:var(--ink)] truncate"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {activeSession.title}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[color:var(--moss)] font-mono tabular-nums">
                  <span className="font-sans font-semibold text-[color:var(--leaf)] truncate max-w-[180px]">
                    {activeGroup?.name}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{activeSession.dateKey}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {hasLateCutoff ? `遅刻 ${lateCutoffHHMM}` : '遅刻判定なし'}
                  </span>
                </div>
              </div>
            </div>

            {onOpenManage && (
              <button
                type="button"
                onClick={onOpenManage}
                className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                クラス管理
              </button>
            )}
          </div>

          {error && (
            <div role="alert" className="oa-banner-error p-2.5 text-xs shrink-0">
              {error}
            </div>
          )}

          {/* 50 / 50 Split: Left Half Large QR Code, Right Half Large Digital Clock */}
          <div className="flex-1 min-h-0 grid grid-rows-[minmax(0,1.35fr)_minmax(0,1fr)] lg:grid-rows-1 lg:grid-cols-2 gap-3 lg:gap-4 items-stretch">
            {/* LEFT HALF: Large QR Display */}
            <section
              aria-label="出席確認用QRコード"
              data-testid="qr-display-half"
              className="oa-surface p-3 sm:p-5 flex flex-col items-center justify-between text-center gap-2 sm:gap-3 min-h-0 overflow-hidden"
            >
              <div className="w-full flex-1 min-h-0 flex items-center justify-center">
                <QrCodeDisplay
                  value={qrPayload}
                  size={760}
                  responsive
                  label={`${activeSession.title} の出席QRコード`}
                />
              </div>

              <div className="w-full max-w-md space-y-2 shrink-0">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-[color:var(--moss)] font-mono tabular-nums">
                    <span>トークン自動更新</span>
                    <span className="font-semibold text-[color:var(--ink)]">
                      あと {secondsLeft} 秒
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[color:var(--leaf)] transition-all duration-500"
                      style={{
                        width: `${Math.max(
                          4,
                          Math.min(100, (secondsLeft / activeSession.rotationSeconds) * 100),
                        )}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] flex flex-wrap items-center justify-between gap-2 text-left">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs text-[color:var(--moss)]">コード</span>
                    <span
                      className="text-sm sm:text-base font-bold font-mono tracking-wider text-[color:var(--ink)] tabular-nums"
                      data-testid="active-session-token"
                    >
                      {activeSession.activeToken}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 sm:gap-2">
                    <button
                      type="button"
                      onClick={() => rotateSessionToken(activeSession)}
                      aria-label="QRトークンを今すぐ更新"
                      className="oa-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      更新
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyPayload}
                      className="oa-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs whitespace-nowrap"
                    >
                      {copied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                          コピー済
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          コピー
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* RIGHT HALF: Large Digital Clock (Turns Red after Late Cutoff) */}
            <section
              aria-label="現在時刻と遅刻判定"
              data-testid="digital-clock-half"
              className="oa-surface p-4 sm:p-6 flex flex-col items-center justify-center text-center min-h-0 gap-2.5 sm:gap-4 overflow-hidden"
            >
              <div className="text-xs sm:text-base font-medium text-[color:var(--moss)] tracking-wide">
                {formatClockDateJa(nowDate)}
              </div>

              <div
                data-testid="digital-clock-time"
                data-late-state={isPastLateCutoff ? 'late' : 'on-time'}
                className={`font-mono tabular-nums font-bold leading-none tracking-tight select-none transition-colors duration-200 text-[clamp(2.5rem,min(11vw,8dvh),4.5rem)] lg:text-[clamp(3.5rem,min(8.5vw,14dvh),9rem)] ${
                  isPastLateCutoff ? 'text-[#dc2626]' : 'text-[color:var(--ink)]'
                }`}
              >
                {formatClockHHMMSS(nowDate)}
              </div>

              <div className="w-full max-w-sm pt-2.5 sm:pt-4 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] space-y-1">
                {hasLateCutoff ? (
                  <>
                    <div
                      data-testid="digital-clock-status"
                      className={`inline-flex items-center justify-center gap-2 text-sm sm:text-base font-semibold ${
                        isPastLateCutoff ? 'text-[#dc2626]' : 'text-[color:var(--leaf)]'
                      }`}
                    >
                      {isPastLateCutoff ? (
                        <>
                          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span>遅刻時刻（{lateCutoffHHMM}）を過ぎています</span>
                        </>
                      ) : (
                        <>
                          <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span>遅刻判定時刻 {lateCutoffHHMM}</span>
                        </>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm font-mono tabular-nums text-[color:var(--moss)]">
                      {isPastLateCutoff
                        ? 'この時刻以降のスキャンは「遅刻」として記録されます'
                        : remainingText}
                    </p>
                  </>
                ) : (
                  <div
                    data-testid="digital-clock-status"
                    className="inline-flex items-center justify-center gap-2 text-sm sm:text-base font-semibold text-[color:var(--moss)]"
                  >
                    <Clock className="w-4 h-4 shrink-0 text-[color:var(--leaf)]" aria-hidden="true" />
                    <span>遅刻判定なし（通常受付中）</span>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      ) : (
        /* Start New Session Form (fallback if arrived with no active session) */
        <div className="max-w-2xl mx-auto oa-surface p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <QrCode className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-[color:var(--ink)]">
                  {activeGroup?.name ? `${activeGroup.name} · ` : ''}新しいQR出席受付を開始
                </h2>
                <p className="text-xs text-[color:var(--moss)]">
                  遅刻判定の時刻を設定してからQRコードを表示します。
                </p>
              </div>
            </div>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                戻る
              </button>
            )}
          </div>

          {error && (
            <div role="alert" className="oa-banner-error p-3 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleStart} className="space-y-4">
            <div>
              <label htmlFor="session-title" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                活動名・セッション名
              </label>
              <input
                id="session-title"
                type="text"
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例: 火曜 放課後練習"
                className="w-full px-3.5 py-2 text-sm"
              />
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rotation-seconds" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                  QRコード自動更新間隔（不正防止）
                </label>
                <select
                  id="rotation-seconds"
                  value={rotationSeconds}
                  onChange={(e) => setRotationSeconds(Number(e.target.value))}
                  className="w-full px-3.5 py-2 text-sm"
                >
                  <option value={15}>15秒ごと（厳格）</option>
                  <option value={30}>30秒ごと（推奨）</option>
                  <option value={60}>60秒ごと</option>
                  <option value={120}>120秒ごと</option>
                </select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="fallback-late-time" className="block text-xs font-medium text-[color:var(--moss)]">
                    遅刻判定の時刻
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-[color:var(--moss)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!enableLateCutoff}
                      onChange={(e) => setEnableLateCutoff(!e.target.checked)}
                      className="rounded border-[color:var(--leaf)] text-[color:var(--leaf)]"
                    />
                    <span>遅刻判定なし</span>
                  </label>
                </div>
                <input
                  id="fallback-late-time"
                  type="time"
                  disabled={!enableLateCutoff}
                  value={lateTimeInput}
                  onChange={(e) => setLateTimeInput(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm font-mono tabular-nums disabled:opacity-45"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[color:var(--moss)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requireLocation}
                    onChange={(e) => {
                      if (e.target.checked && !coords) {
                        handleCaptureLocation();
                      } else {
                        setRequireLocation(e.target.checked);
                      }
                    }}
                    className="rounded border-[color:var(--leaf)] text-[color:var(--leaf)]"
                  />
                  <span>位置情報チェックを有効にする（体育館・教室付近のみ許可）</span>
                </label>
                <button
                  type="button"
                  onClick={handleCaptureLocation}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[color:var(--leaf)] hover:underline"
                >
                  <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                  現在地を取得
                </button>
              </div>

              {requireLocation && coords && (
                <div className="oa-surface-soft flex flex-wrap items-center gap-3 text-xs text-[color:var(--moss)] p-3">
                  <span className="font-mono tabular-nums">
                    中心座標: {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
                  </span>
                  <label className="inline-flex items-center gap-1.5">
                    <span>許容半径</span>
                    <select
                      value={locationRadiusMeters}
                      onChange={(e) => setLocationRadiusMeters(Number(e.target.value))}
                      className="px-2 py-1 text-xs"
                    >
                      <option value={80}>80m</option>
                      <option value={150}>150m</option>
                      <option value={300}>300m</option>
                    </select>
                  </label>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={starting}
              className="oa-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm whitespace-nowrap"
            >
              <QrCode className="w-4 h-4" aria-hidden="true" />
              {starting ? '準備中...' : 'QRコードを表示して受付開始'}
            </button>
          </form>
        </div>
      )}

      {/* Back Button Confirmation Popup: Close Session or Keep Active */}
      <AnimatePresence>
        {showBackModal && activeSession && (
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
              aria-labelledby="qr-back-close-dialog-title"
              data-testid="qr-back-confirm-dialog"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-md w-full p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <PowerOff
                    className="w-5 h-5 text-[color:var(--error)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <h3
                      id="qr-back-close-dialog-title"
                      className="text-base font-bold text-[color:var(--ink)]"
                    >
                      出席受付を終了しますか？
                    </h3>
                    <p className="text-xs text-[color:var(--moss)] mt-1 leading-relaxed">
                      「{activeSession.title}」のQR出席受付が進行中です。受付を終了してから戻るか、受付を続けたまま戻るか選択してください。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="閉じる"
                  disabled={closingSession}
                  onClick={() => setShowBackModal(false)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={closingSession}
                  onClick={() => void handleCloseAndBack()}
                  data-testid="confirm-close-and-back"
                  className="oa-btn-danger w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm whitespace-nowrap"
                >
                  <PowerOff className="w-4 h-4" aria-hidden="true" />
                  <span>{closingSession ? '終了処理中...' : '受付を終了して戻る'}</span>
                </button>
                <button
                  type="button"
                  disabled={closingSession}
                  onClick={handleKeepActiveAndBack}
                  data-testid="confirm-keep-and-back"
                  className="oa-btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm whitespace-nowrap"
                >
                  <span>受付を続けたまま戻る</span>
                </button>
                <button
                  type="button"
                  disabled={closingSession}
                  onClick={() => setShowBackModal(false)}
                  className="oa-btn-secondary w-full px-4 py-2 text-xs whitespace-nowrap"
                >
                  キャンセル
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
