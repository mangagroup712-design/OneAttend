import { useMemo } from 'react';
import { QrCode, Users } from 'lucide-react';
import { useClub } from '../context/ClubContext';
import {
  calculateMemberStats,
  calculateOverallAttendanceRate,
  calculateSessionStats,
  formatTimestampJa,
} from '../utils/attendanceLogic';
import {
  LiveSessionRing,
  MemberRateBreakdownChart,
  SessionAttendanceTrendChart,
} from './charts/AttendanceCharts';
import { StatusIndicator } from './StatusBadge';
import { TerminalDevicePanel } from './TerminalDevicePanel';

export function OwnerDashboard({
  onNavigateTab,
}: {
  onNavigateTab: (tab: 'kiosk' | 'members' | 'records') => void;
}) {
  const { activeGroup, members, sessions, records } = useClub();

  const memberSummaries = useMemo(
    () => calculateMemberStats(members, sessions, records),
    [members, sessions, records],
  );
  const sessionSummaries = useMemo(
    () => calculateSessionStats(sessions, records, members.length),
    [sessions, records, members.length],
  );
  const overallRate = useMemo(
    () => calculateOverallAttendanceRate(memberSummaries),
    [memberSummaries],
  );

  const activeSession = useMemo(
    () => sessions.find((s) => s.status === 'active') ?? null,
    [sessions],
  );

  const activeSessionAttended = useMemo(() => {
    if (!activeSession) return 0;
    return records.filter(
      (r) =>
        r.sessionId === activeSession.sessionId &&
        (r.status === 'present' || r.status === 'late'),
    ).length;
  }, [activeSession, records]);

  const recentFeed = useMemo(
    () => [...records].sort((a, b) => b.scannedAtMs - a.scannedAtMs).slice(0, 8),
    [records],
  );

  return (
    <div className="space-y-6">
      {/* Top Action & Active Session Banner */}
      <div className="oa-surface p-5 flex flex-wrap items-center justify-between gap-4">
        {activeSession ? (
          <>
            <LiveSessionRing attended={activeSessionAttended} total={members.length} />
            <div className="flex-1 min-w-[220px]">
              <div className="text-xs font-semibold text-[color:var(--leaf)]">受付中のセッション</div>
              <div className="text-base font-bold text-[color:var(--ink)] mt-0.5">
                {activeSession.title}
              </div>
              <div className="text-xs text-[color:var(--moss)] font-mono tabular-nums mt-0.5">
                {activeSession.dateKey} · 確認コード {activeSession.activeToken}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('kiosk')}
              className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-sm whitespace-nowrap"
            >
              <QrCode className="w-4 h-4" aria-hidden="true" />
              QRコード画面を開く
            </button>
          </>
        ) : (
          <>
            <div>
              <h2 className="text-base font-bold text-[color:var(--ink)]">
                {activeGroup?.name} ダッシュボード
              </h2>
              <p className="text-xs text-[color:var(--moss)] mt-0.5">
                現在受付中のQRセッションはありません。練習開始時にQRコードを発行してください。
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigateTab('members')}
                className="oa-btn-secondary inline-flex items-center gap-2 px-4 py-2 text-sm whitespace-nowrap"
              >
                <Users className="w-4 h-4" aria-hidden="true" />
                メンバー招待
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('kiosk')}
                className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm whitespace-nowrap"
              >
                <QrCode className="w-4 h-4" aria-hidden="true" />
                QR出席受付を開始
              </button>
            </div>
          </>
        )}
      </div>

      {/* 4-column KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="oa-surface p-4">
          <div className="text-xs text-[color:var(--moss)]">グループ平均出席率</div>
          <div
            className="text-2xl font-bold text-[color:var(--ink)] font-mono tabular-nums mt-1"
            data-testid="kpi-overall-rate"
          >
            {overallRate}%
          </div>
          <div className="text-xs text-[color:color-mix(in_srgb,var(--ink)_55%,transparent)] mt-1">
            公欠除外ベース
          </div>
        </div>
        <div className="oa-surface p-4">
          <div className="text-xs text-[color:var(--moss)]">登録メンバー数</div>
          <div
            className="text-2xl font-bold text-[color:var(--ink)] font-mono tabular-nums mt-1"
            data-testid="kpi-member-count"
          >
            {members.length}名
          </div>
          <div className="text-xs text-[color:color-mix(in_srgb,var(--ink)_55%,transparent)] mt-1">
            認証済みアカウント
          </div>
        </div>
        <div className="oa-surface p-4">
          <div className="text-xs text-[color:var(--moss)]">累計実施回数</div>
          <div
            className="text-2xl font-bold text-[color:var(--ink)] font-mono tabular-nums mt-1"
            data-testid="kpi-session-count"
          >
            {sessions.length}回
          </div>
          <div className="text-xs text-[color:color-mix(in_srgb,var(--ink)_55%,transparent)] mt-1">
            受付中 {sessions.filter((s) => s.status === 'active').length}件
          </div>
        </div>
        <div className="oa-surface p-4">
          <div className="text-xs text-[color:var(--moss)]">総スキャン記録数</div>
          <div
            className="text-2xl font-bold text-[color:var(--ink)] font-mono tabular-nums mt-1"
            data-testid="kpi-record-count"
          >
            {records.length}件
          </div>
          <div className="text-xs text-[color:color-mix(in_srgb,var(--ink)_55%,transparent)] mt-1">
            リアルタイム同期
          </div>
        </div>
      </div>

      {/* Main Analytics Split */}
      <div className="grid lg:grid-cols-12 gap-6">
        <section className="min-w-0 lg:col-span-7 oa-surface p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[color:var(--ink)]">活動日ごとの出席率・人数推移</h3>
              <p className="text-xs text-[color:var(--moss)] mt-0.5">
                直近12回分の出席・遅刻・公欠の内訳と出席率ライン
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('records')}
              className="text-xs font-medium text-[color:var(--leaf)] hover:underline whitespace-nowrap"
            >
              詳細履歴・CSV出力へ
            </button>
          </div>
          <SessionAttendanceTrendChart data={sessionSummaries} />
        </section>

        <section className="min-w-0 lg:col-span-5 oa-surface p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[color:var(--ink)]">メンバー別リアルタイム出席率</h3>
              <p className="text-xs text-[color:var(--moss)] mt-0.5">
                出席＋遅刻を出席扱い、公欠を母数から除外して算出
              </p>
            </div>
          </div>
          <MemberRateBreakdownChart summaries={memberSummaries} />
        </section>
      </div>

      {/* Recent Real-Time Check-in Feed */}
      <section className="min-w-0 oa-surface p-5 space-y-3">
        <h3 className="text-sm font-bold text-[color:var(--ink)]">最新の出欠ログ</h3>
        {recentFeed.length === 0 ? (
          <p className="text-sm text-[color:var(--moss)] py-4">まだ出欠記録がありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[color:color-mix(in_srgb,var(--ink)_12%,transparent)] text-xs text-[color:var(--moss)]">
                  <th className="py-2 pr-4 font-medium">日時</th>
                  <th className="py-2 pr-4 font-medium">活動名</th>
                  <th className="py-2 pr-4 font-medium">氏名</th>
                  <th className="py-2 pr-4 font-medium">ステータス</th>
                  <th className="py-2 font-medium">メモ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] text-sm">
                {recentFeed.map((r) => (
                  <tr key={r.attendanceId} className="hover:bg-white/60">
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-xs text-[color:var(--moss)] whitespace-nowrap">
                      {formatTimestampJa(r.scannedAtMs)}
                    </td>
                    <td className="py-2.5 pr-4 text-[color:var(--ink)] whitespace-nowrap">{r.sessionTitle}</td>
                    <td className="py-2.5 pr-4 font-medium text-[color:var(--ink)] whitespace-nowrap">
                      {r.memberName}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
                      <StatusIndicator status={r.status} />
                    </td>
                    <td className="py-2.5 text-xs text-[color:var(--moss)] truncate max-w-[220px]">
                      {r.note || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Terminal kiosk devices (Raspberry Pi etc.) */}
      <TerminalDevicePanel />
    </div>
  );
}
