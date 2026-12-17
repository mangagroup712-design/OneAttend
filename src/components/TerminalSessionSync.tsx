import { useCallback, useEffect, useRef, useState } from 'react';
import { MonitorSmartphone, OctagonX, RefreshCw, X } from 'lucide-react';
import { terminalApi } from './TerminalDevicePanel';
import { QrCodeDisplay } from './QrCodeCanvas';

interface ActiveSession {
  sessionId: string;
  title: string;
  qrPayload: string;
  lateAfterMs: number;
  startedByDeviceId: string;
}

interface Summary {
  present: number;
  late: number;
  total: number;
}

/**
 * Detects a reception started from a terminal (Raspberry Pi) via the
 * terminal API, for when the browser's own session subscription has not
 * picked it up. Offers to sync-display it here or force-close it.
 */
export function TerminalSessionSync({
  groupId,
  browserReceiving,
}: {
  groupId: string;
  browserReceiving: boolean;
}) {
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [closing, setClosing] = useState(false);
  const syncingRef = useRef(false);
  syncingRef.current = syncing;

  const poll = useCallback(async () => {
    try {
      const data = await terminalApi<{ session: ActiveSession | null; summary?: Summary }>(
        `/api/terminal/active-session?groupId=${encodeURIComponent(groupId)}`,
      );
      setSession(data.session);
      setSummary(data.summary ?? null);
      if (!data.session) setSyncing(false);
    } catch {
      // Terminal API not configured / offline: stay silent.
    }
  }, [groupId]);

  useEffect(() => {
    void poll();
    const id = window.setInterval(() => void poll(), syncingRef.current ? 3000 : 6000);
    return () => window.clearInterval(id);
  }, [poll, syncing]);

  if (!session) return null;
  const fromTerminal = Boolean(session.startedByDeviceId);
  if (!fromTerminal && browserReceiving) return null;
  if (!syncing && dismissedId === session.sessionId) return null;

  const forceClose = async () => {
    if (!window.confirm('ラズパイ（ターミナル）の受付を強制終了しますか？端末トークンも失効します。')) {
      return;
    }
    setClosing(true);
    try {
      await terminalApi('/api/terminal/active-session/close', {
        method: 'POST',
        body: JSON.stringify({ groupId }),
      });
      setSession(null);
      setSyncing(false);
    } catch {
      window.alert('強制終了に失敗しました。');
    } finally {
      setClosing(false);
    }
  };

  if (syncing) {
    return (
      <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" role="dialog" aria-label="ターミナル受付の同期表示">
        <div className="oa-surface max-w-2xl w-full p-6 space-y-4 text-center">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-bold text-[color:var(--ink)] inline-flex items-center gap-2">
              <MonitorSmartphone className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
              ラズパイで受付中（同期表示）
            </h3>
            <button
              type="button"
              onClick={() => setSyncing(false)}
              aria-label="閉じる"
              className="oa-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              閉じる
            </button>
          </div>
          <p className="text-sm text-[color:var(--moss)]">{session.title}</p>
          <div className="flex justify-center">
            <QrCodeDisplay value={session.qrPayload} size={520} responsive label="出席QRコード（同期表示）" />
          </div>
          {summary && (
            <p className="text-sm text-[color:var(--ink)] tabular-nums">
              出席 {summary.present}名 ・ 遅刻 {summary.late}名
            </p>
          )}
          <button
            type="button"
            onClick={() => void forceClose()}
            disabled={closing}
            className="oa-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-sm text-[color:var(--error)]"
          >
            <OctagonX className="w-4 h-4" aria-hidden="true" />
            {closing ? '終了中…' : '受付を強制終了する'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="oa-surface px-5 py-4 flex flex-wrap items-center justify-between gap-3 border border-[color:color-mix(in_srgb,var(--leaf)_40%,transparent)]" role="alert">
      <p className="text-sm text-[color:var(--ink)] inline-flex items-center gap-2">
        <MonitorSmartphone className="w-5 h-5 text-[color:var(--leaf)] shrink-0" aria-hidden="true" />
        ラズパイ（ターミナル）で受付中です。ステータスを同期して表示しますか？
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSyncing(true)}
          className="oa-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm whitespace-nowrap"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          同期して表示
        </button>
        <button
          type="button"
          onClick={() => void forceClose()}
          disabled={closing}
          className="oa-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-sm whitespace-nowrap text-[color:var(--error)]"
        >
          <OctagonX className="w-4 h-4" aria-hidden="true" />
          {closing ? '終了中…' : '強制終了'}
        </button>
        <button
          type="button"
          onClick={() => setDismissedId(session.sessionId)}
          className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-sm whitespace-nowrap"
        >
          あとで
        </button>
      </div>
    </div>
  );
}
