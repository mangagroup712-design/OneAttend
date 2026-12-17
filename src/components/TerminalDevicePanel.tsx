import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, KeyRound, MonitorSmartphone, RefreshCw, TerminalSquare, Trash2 } from 'lucide-react';
import { auth } from '../lib/firebase';
import { formatTimestampJa } from '../utils/attendanceLogic';

interface TerminalDevice {
  deviceId: string;
  name: string;
  createdAtMs: number;
  lastSeenAtMs: number;
  revokedAtMs: number;
  status: 'pending' | 'approved' | 'revoked';
}

type PanelState = 'loading' | 'ready' | 'not_configured' | 'error';

// Terminal API base URL. The terminal API runs on Cloudflare Workers
// (no-billing deployment), so default to that Worker.
// Override with VITE_TERMINAL_API_URL if the Worker URL changes.
const TERMINAL_API_BASE = String(
  import.meta.env.VITE_TERMINAL_API_URL ?? 'https://1attend.max7.work',
).replace(/\/+$/, '');

export async function terminalApi<T>(path: string, init?: RequestInit): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error('unauthorized');
  const idToken = await user.getIdToken();
  const res = await fetch(`${TERMINAL_API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `http_${res.status}`);
  }
  return data as T;
}

export function TerminalDevicePanel() {
  const [state, setState] = useState<PanelState>('loading');
  const [devices, setDevices] = useState<TerminalDevice[]>([]);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [codeExpiresAtMs, setCodeExpiresAtMs] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [issuing, setIssuing] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const loadDevices = useCallback(async () => {
    try {
      const data = await terminalApi<{ devices: TerminalDevice[] }>('/api/terminal/devices');
      setDevices(data.devices);
      setState('ready');
    } catch (err) {
      if (err instanceof Error && err.message === 'terminal_not_configured') {
        setState('not_configured');
      } else {
        setState('error');
      }
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const hasPending = devices.some((d) => d.revokedAtMs === 0 && d.status === 'pending');
  useEffect(() => {
    if (!hasPending && !pairingCode) return;
    const id = window.setInterval(() => void loadDevices(), 3000);
    return () => window.clearInterval(id);
  }, [hasPending, pairingCode, loadDevices]);

  useEffect(() => {
    if (!pairingCode) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((codeExpiresAtMs - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left <= 0) {
        setPairingCode(null);
        void loadDevices();
      }
    };
    tick();
    timerRef.current = window.setInterval(tick, 1000);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, [pairingCode, codeExpiresAtMs, loadDevices]);

  const issueCode = async () => {
    setIssuing(true);
    setMessage(null);
    try {
      const data = await terminalApi<{ code: string; expiresAtMs: number }>(
        '/api/terminal/pairing-code',
        { method: 'POST', body: JSON.stringify({}) },
      );
      setPairingCode(data.code);
      setCodeExpiresAtMs(data.expiresAtMs);
    } catch (err) {
      setMessage(
        err instanceof Error && err.message === 'terminal_not_configured'
          ? 'サーバー側のターミナルAPIが未設定です。'
          : 'ペアリングコードの発行に失敗しました。',
      );
    } finally {
      setIssuing(false);
    }
  };

  const revoke = async (device: TerminalDevice) => {
    if (!window.confirm(`端末「${device.name}」を失効しますか？この端末は再ペアリングが必要になります。`)) {
      return;
    }
    setRevokingId(device.deviceId);
    setMessage(null);
    try {
      await terminalApi(`/api/terminal/devices/${device.deviceId}/revoke`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadDevices();
    } catch {
      setMessage('端末の失効に失敗しました。');
    } finally {
      setRevokingId(null);
    }
  };

  const approve = async (device: TerminalDevice) => {
    setApprovingId(device.deviceId);
    setMessage(null);
    try {
      await terminalApi(`/api/terminal/devices/${device.deviceId}/approve`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadDevices();
    } catch {
      setMessage('端末の承認に失敗しました。');
    } finally {
      setApprovingId(null);
    }
  };

  const activeDevices = devices.filter((d) => d.revokedAtMs === 0);

  return (
    <section className="min-w-0 oa-surface p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[color:var(--ink)] inline-flex items-center gap-2">
            <TerminalSquare className="w-4 h-4 text-[color:var(--leaf)]" aria-hidden="true" />
            ターミナル端末（Raspberry Pi等）
          </h3>
          <p className="text-xs text-[color:var(--moss)] mt-0.5">
            部室の低スペック端末でQRと時計だけを表示できます。ペアリング後にここで承認するまで端末は操作できず、受付を閉じると端末トークンは失効します。
          </p>
        </div>
        {state === 'ready' && (
          <button
            type="button"
            onClick={() => void issueCode()}
            disabled={issuing}
            className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm whitespace-nowrap"
          >
            <KeyRound className="w-4 h-4" aria-hidden="true" />
            {issuing ? '発行中…' : 'ペアリングコードを発行'}
          </button>
        )}
      </div>

      {state === 'loading' && (
        <p className="text-sm text-[color:var(--moss)]">端末情報を確認しています…</p>
      )}

      {state === 'not_configured' && (
        <p className="text-sm text-[color:var(--moss)]">
          サーバー側のターミナルAPIが未設定です（サービスアカウント未登録）。設定後にここからペアリングできます。
        </p>
      )}

      {state === 'error' && (
        <div className="flex items-center gap-3">
          <p className="text-sm text-[color:var(--error)]">端末情報の取得に失敗しました。</p>
          <button
            type="button"
            onClick={() => void loadDevices()}
            className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            再読み込み
          </button>
        </div>
      )}

      {pairingCode && (
        <div className="rounded-xl border border-[color:color-mix(in_srgb,var(--leaf)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--lime)_14%,white)] px-5 py-4 text-center space-y-1">
          <div className="text-xs font-medium text-[color:var(--leaf)]">
            ターミナルでこの6桁コードを入力してください
          </div>
          <div className="text-4xl font-bold tracking-[0.35em] font-mono tabular-nums text-[color:var(--ink)] pl-[0.35em]">
            {pairingCode}
          </div>
          <div className="text-xs text-[color:var(--moss)] tabular-nums">
            有効期限まで あと {Math.floor(secondsLeft / 60)}分{String(secondsLeft % 60).padStart(2, '0')}秒（1回だけ使えます）
          </div>
        </div>
      )}

      {message && <p className="text-sm text-[color:var(--error)]">{message}</p>}

      {state === 'ready' && (
        activeDevices.length === 0 ? (
          <p className="text-sm text-[color:var(--moss)]">
            ペアリング済みの端末はありません。コードを発行してターミナルで入力してください。
          </p>
        ) : (
          <ul className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)]">
            {activeDevices.map((device) => (
              <li key={device.deviceId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[color:var(--ink)] inline-flex items-center gap-2">
                    <MonitorSmartphone className="w-4 h-4 text-[color:var(--leaf)]" aria-hidden="true" />
                    {device.name}
                  </div>
                  <div className="text-xs text-[color:var(--moss)] mt-0.5 tabular-nums">
                    登録 {formatTimestampJa(device.createdAtMs)}
                    {device.lastSeenAtMs > 0 && <> ・ 最終接続 {formatTimestampJa(device.lastSeenAtMs)}</>}
                    {device.status === 'pending' && (
                      <span className="ml-2 font-semibold text-[color:var(--error)]">承認待ち</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                {device.status === 'pending' && (
                  <button
                    type="button"
                    onClick={() => void approve(device)}
                    disabled={approvingId === device.deviceId}
                    className="oa-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    {approvingId === device.deviceId ? '承認中…' : '承認する'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void revoke(device)}
                  disabled={revokingId === device.deviceId}
                  className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {revokingId === device.deviceId ? '失効中…' : '失効する'}
                </button>
                </div>
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  );
}
