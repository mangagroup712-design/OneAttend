import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Copy,
  Check,
  MapPin,
  Maximize2,
  Minimize2,
  PowerOff,
  QrCode,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { useClub } from '../context/ClubContext';
import { encodeQrPayload, formatTimestampJa } from '../utils/attendanceLogic';
import { QrCodeDisplay } from './QrCodeCanvas';
import { LiveSessionRing } from './charts/AttendanceCharts';
import { StatusIndicator } from './StatusBadge';

interface QrKioskPanelProps {
  onBack?: () => void;
  onOpenManage?: () => void;
}

export function QrKioskPanel({ onBack, onOpenManage }: QrKioskPanelProps = {}) {
  const {
    activeGroup,
    members,
    sessions,
    records,
    startSession,
    rotateSessionToken,
    closeSession,
  } = useClub();

  const [title, setTitle] = useState('放課後練習');
  const [rotationSeconds, setRotationSeconds] = useState(30);
  const [lateAfterMinutes, setLateAfterMinutes] = useState(15);
  const [requireLocation, setRequireLocation] = useState(false);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locationRadiusMeters, setLocationRadiusMeters] = useState(150);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(30);

  const activeSession = useMemo(
    () => sessions.find((s) => s.status === 'active') ?? null,
    [sessions],
  );
  const activeSessionRef = React.useRef(activeSession);
  activeSessionRef.current = activeSession;

  const activeSessionId = activeSession?.sessionId ?? null;
  const activeToken = activeSession?.activeToken ?? null;
  const activeRotationSec = activeSession?.rotationSeconds ?? 30;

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
    setStarting(true);
    try {
      await startSession({
        title,
        rotationSeconds,
        lateAfterMinutes,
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

  const sessionRecords = useMemo(() => {
    if (!activeSession) return [];
    return records
      .filter((r) => r.sessionId === activeSession.sessionId)
      .sort((a, b) => b.scannedAtMs - a.scannedAtMs);
  }, [activeSession, records]);

  const attendedCount = sessionRecords.filter(
    (r) => r.status === 'present' || r.status === 'late',
  ).length;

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

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 bg-[color:var(--foam)] overflow-y-auto p-6 lg:p-10'
          : 'space-y-6 max-w-6xl mx-auto'
      }
    >
      {activeSession ? (
        <div className="space-y-6 max-w-6xl mx-auto">
          <div className="oa-surface p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              {onBack && !isFullscreen && (
                <button
                  type="button"
                  onClick={onBack}
                  aria-label="前の画面に戻る"
                  className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  戻る
                </button>
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[color:var(--leaf)] truncate">
                  {activeGroup?.name} · QR出席受付中
                </div>
                <h2
                  className="text-xl font-medium text-[color:var(--ink)] mt-0.5 truncate"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {activeSession.title}
                </h2>
                <div className="flex flex-wrap items-center gap-3 text-xs text-[color:var(--moss)] mt-1 font-mono tabular-nums">
                  <span>実施日 {activeSession.dateKey}</span>
                  <span aria-hidden="true">·</span>
                  <span>更新間隔 {activeSession.rotationSeconds}秒</span>
                  {activeSession.lateAfterMs > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>遅刻判定 {formatTimestampJa(activeSession.lateAfterMs).slice(11)}以降</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onOpenManage && !isFullscreen && (
                <button
                  type="button"
                  onClick={onOpenManage}
                  className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  クラス管理
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsFullscreen((v) => !v)}
                className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap"
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    通常表示に戻す
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    大画面キオスク表示
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => closeSession(activeSession.sessionId)}
                className="oa-btn-danger inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap"
              >
                <PowerOff className="w-3.5 h-3.5" aria-hidden="true" />
                受付を終了
              </button>
            </div>
          </div>

          <div className="grid lg:grid-cols-12 gap-6 items-start">
            {/* QR Code Display Column */}
            <div className="lg:col-span-6 oa-surface p-6 flex flex-col items-center text-center space-y-5">
              <QrCodeDisplay
                value={qrPayload}
                size={isFullscreen ? 320 : 256}
                label={`${activeSession.title} の出席QRコード`}
              />

              <div className="w-full max-w-xs space-y-2">
                <div className="flex items-center justify-between text-xs text-[color:var(--moss)] font-mono tabular-nums">
                  <span>セキュリティトークン自動更新</span>
                  <span className="font-semibold text-[color:var(--ink)]">あと {secondsLeft} 秒</span>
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

              <div className="w-full pt-3 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] flex flex-wrap items-center justify-between gap-3 text-left">
                <div>
                  <div className="text-xs text-[color:var(--moss)]">手入力用ワンタイムコード</div>
                  <div
                    className="text-lg font-bold font-mono tracking-wider text-[color:var(--ink)] tabular-nums"
                    data-testid="active-session-token"
                  >
                    {activeSession.activeToken}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => rotateSessionToken(activeSession)}
                    aria-label="QRトークンを今すぐ更新"
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    今すぐ更新
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyPayload}
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                        コピー済
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        QR文字列コピー
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Real-time Arrivals Column */}
            <div className="lg:col-span-6 oa-surface p-6 space-y-5">
              <div className="flex items-center justify-between border-b border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] pb-4">
                <LiveSessionRing attended={attendedCount} total={members.length} />
                <div className="text-right text-xs text-[color:var(--moss)] font-mono tabular-nums">
                  <div>未記録 {Math.max(0, members.length - sessionRecords.length)} 名</div>
                  <div className="mt-0.5">スキャン済 {sessionRecords.length} 名</div>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-[color:var(--ink)] mb-3">
                  リアルタイム出席状況
                </h3>
                {sessionRecords.length === 0 ? (
                  <p className="text-sm text-[color:var(--moss)] py-8 text-center">
                    生徒がQRコードをスキャンすると、ここにリアルタイムで表示されます。
                  </p>
                ) : (
                  <ul className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] max-h-80 overflow-y-auto">
                    {sessionRecords.map((rec) => (
                      <li
                        key={rec.attendanceId}
                        className="py-2.5 flex items-center justify-between gap-3 text-sm"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-[color:var(--ink)] truncate">
                            {rec.memberName}
                          </div>
                          <div className="text-xs text-[color:var(--moss)] font-mono tabular-nums">
                            {formatTimestampJa(rec.scannedAtMs).slice(11)}
                            {rec.note ? ` · ${rec.note}` : ''}
                          </div>
                        </div>
                        <StatusIndicator status={rec.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Start New Session Form */
        <div className="max-w-2xl mx-auto oa-surface p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <QrCode className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-[color:var(--ink)]">
                  {activeGroup?.name ? `${activeGroup.name} · ` : ''}新しいQR出席受付を開始
                </h2>
                <p className="text-xs text-[color:var(--moss)]">
                  動的ワンタイムトークン付きQRコードを発行し、生徒のスキャンを受け付けます。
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

              <div>
                <label htmlFor="late-minutes" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                  遅刻判定ライン（開始後）
                </label>
                <select
                  id="late-minutes"
                  value={lateAfterMinutes}
                  onChange={(e) => setLateAfterMinutes(Number(e.target.value))}
                  className="w-full px-3.5 py-2 text-sm"
                >
                  <option value={0}>遅刻判定なし（すべて出席）</option>
                  <option value={5}>5分後から遅刻</option>
                  <option value={10}>10分後から遅刻</option>
                  <option value={15}>15分後から遅刻</option>
                  <option value={30}>30分後から遅刻</option>
                </select>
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
              className="oa-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm"
            >
              <QrCode className="w-4 h-4" aria-hidden="true" />
              {starting ? '準備中...' : 'QRコードを表示して受付開始'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
