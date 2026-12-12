import React, { useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, CheckCircle2, QrCode, StopCircle } from 'lucide-react';
import { useClub } from '../context/ClubContext';
import {
  encodeQrPayload,
  formatTimestampJa,
  parseQrPayload,
} from '../utils/attendanceLogic';
import { StatusIndicator } from './StatusBadge';

export function StudentScannerPanel() {
  const {
    isDemoMode,
    user,
    activeGroup,
    sessions,
    records,
    checkInWithQr,
  } = useClub();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanSuccess, setScanSuccess] = useState<{
    sessionTitle: string;
    status: 'present' | 'late';
  } | null>(null);

  const stopCamera = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const getCurrentPositionOptional = (): Promise<{ lat: number; lng: number } | null> =>
    new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(null);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 4000 },
      );
    });

  const submitParsedQr = async (raw: string, method: 'qr' | 'manual_code') => {
    setScanError(null);
    setScanSuccess(null);
    const parsed = parseQrPayload(raw);
    if (!parsed) {
      setScanError('有効なQRコードデータではありません。先生画面のQRコードを読み取ってください。');
      return;
    }
    setSubmitting(true);
    try {
      const coords = await getCurrentPositionOptional();
      const result = await checkInWithQr(parsed, method, noteInput, coords);
      setScanSuccess(result);
      setManualInput('');
      setNoteInput('');
      stopCamera();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : '出席の記録に失敗しました。');
    } finally {
      setSubmitting(false);
    }
  };

  const startCamera = async () => {
    setScanError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanError('このブラウザではカメラを起動できません。下のコード入力欄をご利用ください。');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraActive(true);

      const scanFrame = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imgData.data, imgData.width, imgData.height);
            if (code && code.data) {
              void submitParsedQr(code.data, 'qr');
              return;
            }
          }
        }
        rafRef.current = requestAnimationFrame(scanFrame);
      };

      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
        rafRef.current = requestAnimationFrame(scanFrame);
      });
    } catch {
      setScanError('カメラの使用が許可されませんでした。ブラウザ設定をご確認いただくか、下のコード入力をご利用ください。');
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) {
      setScanError('QR文字列またはセッション確認コードを入力してください。');
      return;
    }
    await submitParsedQr(manualInput, 'manual_code');
  };

  const demoActiveSession = useMemo(
    () => (isDemoMode ? sessions.find((s) => s.status === 'active') ?? null : null),
    [isDemoMode, sessions],
  );

  const myRecords = useMemo(
    () =>
      records
        .filter((r) => r.uid === user?.uid)
        .sort((a, b) => b.scannedAtMs - a.scannedAtMs),
    [records, user],
  );

  const myStats = useMemo(() => {
    const present = myRecords.filter((r) => r.status === 'present').length;
    const late = myRecords.filter((r) => r.status === 'late').length;
    const excused = myRecords.filter((r) => r.status === 'excused').length;
    const total = Math.max(activeGroup?.totalSessions ?? 0, myRecords.length);
    const denom = Math.max(0, total - excused);
    const rate = denom === 0 ? (total === 0 ? 0 : 100) : Math.round(((present + late) / denom) * 1000) / 10;
    return { present, late, excused, total, rate };
  }, [myRecords, activeGroup]);

  return (
    <div className="space-y-6">
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 oa-surface p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <QrCode className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[color:var(--ink)]">QRコード出席スキャン</h2>
              <p className="text-xs text-[color:var(--moss)] opacity-80">
                先生側の画面に表示されているQRコードをスキャンすると、即座に出席が保存されます。
              </p>
            </div>
          </div>

          {scanSuccess && (
            <div
              role="status"
              data-testid="checkin-success-banner"
              className="oa-banner-ok p-4 flex items-start gap-3"
            >
              <CheckCircle2 className="w-5 h-5 text-[color:var(--leaf)] shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="text-sm font-bold text-[color:var(--ink)]">
                  「{scanSuccess.sessionTitle}」の{scanSuccess.status === 'late' ? '遅刻' : '出席'}を記録しました
                </div>
                <div className="text-xs text-[color:var(--moss)] mt-0.5">
                  管理画面のリアルタイムダッシュボードへ反映済みです。
                </div>
              </div>
            </div>
          )}

          {scanError && (
            <div role="alert" className="oa-banner-error p-3.5 text-sm">
              {scanError}
            </div>
          )}

          <div className="bg-[color:var(--ink)] rounded-xl overflow-hidden aspect-square max-h-72 mx-auto flex items-center justify-center relative">
            {cameraActive ? (
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="text-center p-6 space-y-3">
                <Camera className="w-8 h-8 text-[color:var(--lime)] mx-auto" aria-hidden="true" />
                <p className="text-xs text-white/80">
                  「カメラを起動してスキャン」を押すとQRコードの自動読み取りが始まります
                </p>
              </div>
            )}
            <canvas ref={canvasRef} className="hidden" />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {!cameraActive ? (
              <button
                type="button"
                onClick={startCamera}
                className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-sm whitespace-nowrap shrink-0"
              >
                <Camera className="w-4 h-4" aria-hidden="true" />
                カメラを起動してスキャン
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="oa-btn-danger inline-flex items-center gap-2 px-4 py-2.5 text-sm whitespace-nowrap shrink-0"
              >
                <StopCircle className="w-4 h-4" aria-hidden="true" />
                カメラを停止
              </button>
            )}

            {isDemoMode && demoActiveSession && (
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  submitParsedQr(
                    encodeQrPayload(
                      demoActiveSession.groupId,
                      demoActiveSession.sessionId,
                      demoActiveSession.activeToken,
                    ),
                    'qr',
                  )
                }
                className="oa-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-sm whitespace-nowrap shrink-0"
              >
                <QrCode className="w-4 h-4 text-[color:var(--leaf)]" aria-hidden="true" />
                表示中のQRをスキャン（デモ）
              </button>
            )}
          </div>

          <form onSubmit={handleManualSubmit} className="pt-4 border-t border-[color:var(--ink)]/10 space-y-3">
            <div>
              <label htmlFor="checkin-note" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                連絡メモ（任意・早退予定など）
              </label>
              <input
                id="checkin-note"
                type="text"
                maxLength={200}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="例: 17:30に塾のため早退します"
                className="w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="manual-qr-input" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                カメラが使えない場合：QR文字列を手入力して出席記録
              </label>
              <div className="flex gap-2">
                <input
                  id="manual-qr-input"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="clubqr://v1?g=...&s=...&t=..."
                  className="flex-1 px-3 py-2 text-sm font-mono"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="oa-btn-primary px-4 py-2 text-sm whitespace-nowrap shrink-0"
                >
                  {submitting ? '送信中...' : '出席を送信'}
                </button>
              </div>
            </div>
          </form>
        </section>

        <section className="lg:col-span-5 oa-surface p-6 space-y-5">
          <div>
            <h3 className="text-base font-bold text-[color:var(--ink)]">あなたの出席状況</h3>
            <p className="text-xs text-[color:var(--moss)] opacity-80 mt-0.5">{activeGroup?.name}</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="oa-surface-soft p-3.5">
              <div className="text-xs text-[color:var(--moss)] opacity-80">出席率</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-[color:var(--ink)] mt-0.5">
                {myStats.rate}%
              </div>
            </div>
            <div className="oa-surface-soft p-3.5">
              <div className="text-xs text-[color:var(--moss)] opacity-80">出席 / 遅刻 / 公欠</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[color:var(--ink)] mt-1">
                {myStats.present} · {myStats.late} · {myStats.excused}
              </div>
            </div>
          </div>

          <div>
            <h4 className="text-xs font-semibold text-[color:var(--moss)] mb-2">最近の出席履歴</h4>
            {myRecords.length === 0 ? (
              <p className="text-sm text-[color:var(--moss)] opacity-75 py-4">まだ出席履歴がありません。</p>
            ) : (
              <ul className="divide-y divide-[color:var(--ink)]/10 max-h-72 overflow-y-auto">
                {myRecords.map((rec) => (
                  <li key={rec.attendanceId} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium text-[color:var(--ink)] truncate">{rec.sessionTitle}</div>
                      <div className="text-xs text-[color:var(--moss)] opacity-75 font-mono tabular-nums">
                        {formatTimestampJa(rec.scannedAtMs)}
                      </div>
                    </div>
                    <StatusIndicator status={rec.status} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
