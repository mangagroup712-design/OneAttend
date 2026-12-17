import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { useClub } from '../context/ClubContext';
import { AttendanceStatus } from '../types/attendance';
import {
  buildAttendanceCsv,
  buildMemberSummaryCsv,
  calculateMemberStats,
  formatDateKey,
  formatTimestampJa,
} from '../utils/attendanceLogic';
import { StatusIndicator } from './StatusBadge';

function downloadCsvFile(filename: string, csvText: string) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function RecordsCsvPanel() {
  const { activeGroup, canManage, members, sessions, records, upsertAttendance } = useClub();

  const [selectedSessionId, setSelectedSessionId] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | AttendanceStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const memberSummaries = useMemo(
    () => calculateMemberStats(members, sessions, records),
    [members, sessions, records],
  );

  const activeSelectedSession = useMemo(
    () => sessions.find((s) => s.sessionId === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  const displayRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const recordMap = new Map(records.map((r) => [`${r.sessionId}_${r.uid}`, r]));

    if (activeSelectedSession) {
      return members
        .map((m) => {
          const rec = recordMap.get(`${activeSelectedSession.sessionId}_${m.uid}`);
          const status: AttendanceStatus = rec?.status ?? 'absent';
          return {
            key: `${activeSelectedSession.sessionId}_${m.uid}`,
            session: activeSelectedSession,
            member: m,
            status,
            method: rec?.method ?? 'owner_edit',
            scannedAtMs: rec?.scannedAtMs ?? 0,
            note: rec?.note ?? '',
          };
        })
        .filter((row) => {
          if (statusFilter !== 'all' && row.status !== statusFilter) return false;
          if (q && !row.member.displayName.toLowerCase().includes(q) && !row.member.email.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        });
    }

    const sessionMap = new Map(sessions.map((s) => [s.sessionId, s]));
    const memberMap = new Map(members.map((m) => [m.uid, m]));

    return records
      .map((rec) => ({
        key: rec.attendanceId,
        session: sessionMap.get(rec.sessionId) ?? null,
        member: memberMap.get(rec.uid) ?? null,
        rec,
      }))
      .filter((item) => {
        if (statusFilter !== 'all' && item.rec.status !== statusFilter) return false;
        if (
          q &&
          !item.rec.memberName.toLowerCase().includes(q) &&
          !item.rec.memberEmail.toLowerCase().includes(q) &&
          !item.rec.sessionTitle.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
  }, [activeSelectedSession, members, records, sessions, statusFilter, searchQuery]);

  if (!canManage || !activeGroup) {
    return null;
  }

  const handleExportRecordsCsv = () => {
    const filteredRecords =
      selectedSessionId === 'all'
        ? records
        : records.filter((r) => r.sessionId === selectedSessionId);
    const csv = buildAttendanceCsv(sessions, filteredRecords);
    const datePart = formatDateKey();
    downloadCsvFile(`${activeGroup.name}_出欠履歴_${datePart}.csv`, csv);
  };

  const handleExportSummaryCsv = () => {
    const csv = buildMemberSummaryCsv(memberSummaries);
    const datePart = formatDateKey();
    downloadCsvFile(`${activeGroup.name}_メンバー別出席率_${datePart}.csv`, csv);
  };

  return (
    <div className="space-y-6">
      <section className="oa-surface p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-[color:var(--ink)]">出欠記録・CSVエクスポート</h2>
            <p className="text-xs text-[color:var(--moss)] mt-0.5">
              セッション別の出欠編集（公欠・欠席・遅刻の変更）およびExcel対応CSVファイルのダウンロードができます。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportRecordsCsv}
              className="oa-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              日別出欠一覧 CSV出力
            </button>
            <button
              type="button"
              onClick={handleExportSummaryCsv}
              className="oa-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              メンバー別出席率 CSV出力
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid sm:grid-cols-12 gap-3">
          <div className="sm:col-span-5">
            <label htmlFor="filter-session" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              活動セッションで絞り込み（選択すると全員分の出欠編集が可能）
            </label>
            <select
              id="filter-session"
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className="w-full px-3.5 py-2 text-sm"
            >
              <option value="all">すべての活動ログ</option>
              {sessions.map((s) => (
                <option key={s.sessionId} value={s.sessionId}>
                  {s.dateKey} · {s.title}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <label htmlFor="filter-status" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              ステータス
            </label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | AttendanceStatus)}
              className="w-full px-3.5 py-2 text-sm"
            >
              <option value="all">すべて</option>
              <option value="present">出席</option>
              <option value="late">遅刻</option>
              <option value="excused">公欠</option>
              <option value="absent">欠席</option>
            </select>
          </div>

          <div className="sm:col-span-4">
            <label htmlFor="search-records" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              氏名・メール検索
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-[color:var(--moss)] opacity-60 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                id="search-records"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="氏名やメールアドレス..."
                className="w-full pl-9 pr-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          {activeSelectedSession ? (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[color:color-mix(in_srgb,var(--ink)_12%,transparent)] text-xs text-[color:var(--moss)]">
                  <th className="py-2.5 pr-4 font-medium">氏名</th>
                  <th className="py-2.5 pr-4 font-medium">現在の状態</th>
                  <th className="py-2.5 pr-4 font-medium">記録時刻</th>
                  <th className="py-2.5 pr-4 font-medium">ステータス変更</th>
                  <th className="py-2.5 font-medium">備考メモ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] text-sm">
                {(displayRows as {
                  key: string;
                  session: NonNullable<typeof activeSelectedSession>;
                  member: (typeof members)[number];
                  status: AttendanceStatus;
                  scannedAtMs: number;
                  note: string;
                }[]).map((row) => (
                  <tr key={row.key} className="hover:bg-white/60">
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <div className="font-medium text-[color:var(--ink)]">{row.member.displayName}</div>
                      <div className="text-xs text-[color:var(--moss)]">{row.member.email}</div>
                    </td>
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <StatusIndicator status={row.status} />
                    </td>
                    <td className="py-3 pr-4 font-mono tabular-nums text-xs text-[color:var(--moss)] whitespace-nowrap">
                      {row.scannedAtMs ? formatTimestampJa(row.scannedAtMs) : '-'}
                    </td>
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <select
                        aria-label={`${row.member.displayName} のステータス変更`}
                        value={row.status}
                        disabled={savingKey === row.key}
                        onChange={async (e) => {
                          setSavingKey(row.key);
                          try {
                            await upsertAttendance(
                              row.session,
                              row.member,
                              e.target.value as AttendanceStatus,
                              row.note,
                            );
                          } finally {
                            setSavingKey(null);
                          }
                        }}
                        className="px-2.5 py-1 text-xs"
                      >
                        <option value="present">出席</option>
                        <option value="late">遅刻</option>
                        <option value="excused">公欠</option>
                        <option value="absent">欠席</option>
                      </select>
                    </td>
                    <td className="py-3 text-xs">
                      {editingNoteKey === row.key ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            maxLength={200}
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            className="px-2 py-1 text-xs w-40"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              setSavingKey(row.key);
                              try {
                                await upsertAttendance(row.session, row.member, row.status, noteDraft);
                                setEditingNoteKey(null);
                              } finally {
                                setSavingKey(null);
                              }
                            }}
                            className="oa-btn-primary px-2.5 py-1 text-xs"
                          >
                            保存
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteKey(row.key);
                            setNoteDraft(row.note);
                          }}
                          className="text-[color:var(--leaf)] hover:text-[color:var(--ink)] underline-offset-2 hover:underline"
                        >
                          {row.note || 'メモを追加'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[color:color-mix(in_srgb,var(--ink)_12%,transparent)] text-xs text-[color:var(--moss)]">
                  <th className="py-2.5 pr-4 font-medium">日付</th>
                  <th className="py-2.5 pr-4 font-medium">活動名</th>
                  <th className="py-2.5 pr-4 font-medium">氏名</th>
                  <th className="py-2.5 pr-4 font-medium">ステータス</th>
                  <th className="py-2.5 pr-4 font-medium">記録日時</th>
                  <th className="py-2.5 font-medium">メモ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] text-sm">
                {(displayRows as {
                  key: string;
                  session: (typeof sessions)[number] | null;
                  member: (typeof members)[number] | null;
                  rec: (typeof records)[number];
                }[]).map(({ rec }) => (
                  <tr key={rec.attendanceId} className="hover:bg-white/60">
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-xs text-[color:var(--moss)] whitespace-nowrap">
                      {rec.dateKey}
                    </td>
                    <td className="py-2.5 pr-4 text-[color:var(--ink)] whitespace-nowrap">{rec.sessionTitle}</td>
                    <td className="py-2.5 pr-4 font-medium text-[color:var(--ink)] whitespace-nowrap">
                      {rec.memberName}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
                      <StatusIndicator status={rec.status} />
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-xs text-[color:var(--moss)] whitespace-nowrap">
                      {formatTimestampJa(rec.scannedAtMs)}
                    </td>
                    <td className="py-2.5 text-xs text-[color:var(--moss)] truncate max-w-[200px]">
                      {rec.note || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {displayRows.length === 0 && (
            <p className="text-sm text-[color:var(--moss)] py-8 text-center">
              条件に一致する出欠記録がありません。
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
