import { useState } from 'react';
import { MemberAttendanceSummary, SessionAttendanceSummary } from '../../types/attendance';

export function SessionAttendanceTrendChart({
  data,
}: {
  data: SessionAttendanceSummary[];
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const items = [...data].reverse().slice(-12);

  if (items.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-sm text-[color:var(--moss)] border border-dashed border-[color:color-mix(in_srgb,var(--ink)_18%,transparent)] rounded-xl">
        活動セッションを作成すると、出席率の推移グラフがここに表示されます。
      </div>
    );
  }

  const width = 680;
  const height = 240;
  const padLeft = 42;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const stepX = items.length > 1 ? plotW / items.length : plotW;
  const barW = Math.min(34, Math.max(14, stepX * 0.48));

  const points = items.map((item, i) => {
    const cx = padLeft + i * stepX + stepX / 2;
    const cy = padTop + plotH - (item.attendanceRate / 100) * plotH;
    return { cx, cy, item };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.cx.toFixed(1)} ${p.cy.toFixed(1)}`)
    .join(' ');

  const hovered = hoveredIdx !== null ? points[hoveredIdx] : null;

  return (
    <div className="relative" data-testid="attendance-trend-chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto overflow-visible"
        role="img"
        aria-label="活動ごとの出席率推移グラフ"
      >
        {[0, 25, 50, 75, 100].map((tick) => {
          const y = padTop + plotH - (tick / 100) * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="#bfdcdc"
                strokeWidth="1"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fill="#183d3d"
                className="text-[11px] font-mono tabular-nums opacity-70"
              >
                {tick}%
              </text>
            </g>
          );
        })}

        {points.map(({ cx, item }, i) => {
          const total = Math.max(1, item.totalMembers);
          const presentH = (item.presentCount / total) * plotH;
          const lateH = (item.lateCount / total) * plotH;
          const excusedH = (item.excusedCount / total) * plotH;
          const x = cx - barW / 2;
          const isHovered = hoveredIdx === i;

          return (
            <g
              key={item.sessionId}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              {isHovered && (
                <rect
                  x={cx - stepX / 2 + 2}
                  y={padTop}
                  width={Math.max(barW + 8, stepX - 4)}
                  height={plotH}
                  rx="4"
                  fill="#d4ebea"
                />
              )}
              {/* Present bar */}
              <rect
                x={x}
                y={padTop + plotH - presentH}
                width={barW}
                height={Math.max(0, presentH)}
                fill="#236e6a"
                rx="2"
              />
              {/* Late bar stacked */}
              <rect
                x={x}
                y={padTop + plotH - presentH - lateH}
                width={barW}
                height={Math.max(0, lateH)}
                fill="#8a5a12"
              />
              {/* Excused bar stacked */}
              <rect
                x={x}
                y={padTop + plotH - presentH - lateH - excusedH}
                width={barW}
                height={Math.max(0, excusedH)}
                fill="#5ca6a4"
              />

              <text
                x={cx}
                y={height - 16}
                textAnchor="middle"
                fill="#183d3d"
                className="text-[11px] font-mono tabular-nums"
              >
                {item.dateKey.slice(5)}
              </text>
            </g>
          );
        })}

        {/* Attendance rate trend line */}
        {points.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke="#0d1b1b"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {points.map(({ cx, cy, item }, i) => (
          <circle
            key={`pt-${item.sessionId}`}
            cx={cx}
            cy={cy}
            r={hoveredIdx === i ? 5 : 3.5}
            fill="#70e4cb"
            stroke="#0d1b1b"
            strokeWidth="2"
          />
        ))}
      </svg>

      {hovered && (
        <div className="oa-surface-soft mt-3 flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs">
          <div className="font-medium text-[color:var(--ink)]">
            {hovered.item.dateKey} · {hovered.item.title}
          </div>
          <div className="flex items-center gap-4 font-mono tabular-nums text-[color:var(--moss)]">
            <span>出席率 {hovered.item.attendanceRate}%</span>
            <span className="text-[color:var(--leaf)]">出席 {hovered.item.presentCount}</span>
            <span className="text-[color:var(--warn)]">遅刻 {hovered.item.lateCount}</span>
            <span className="text-[color:var(--moss)]">公欠 {hovered.item.excusedCount}</span>
            <span className="text-[color:var(--error)]">欠席 {hovered.item.absentCount}</span>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-5 text-xs text-[color:var(--moss)]">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-[color:var(--ink)] inline-block" aria-hidden="true" />
          出席率(%)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#236e6a] inline-block" aria-hidden="true" />
          出席
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#8a5a12] inline-block" aria-hidden="true" />
          遅刻
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#5ca6a4] inline-block" aria-hidden="true" />
          公欠
        </span>
      </div>
    </div>
  );
}

export function MemberRateBreakdownChart({
  summaries,
}: {
  summaries: MemberAttendanceSummary[];
}) {
  const sorted = [...summaries].sort((a, b) => b.attendanceRate - a.attendanceRate);

  if (sorted.length === 0) {
    return (
      <p className="text-sm text-[color:var(--moss)] py-8 text-center">
        メンバーデータがありません。
      </p>
    );
  }

  return (
    <div className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)]" data-testid="member-rate-chart">
      {sorted.map((m) => {
        const total = Math.max(1, m.totalSessions);
        const presentPct = (m.presentCount / total) * 100;
        const latePct = (m.lateCount / total) * 100;
        const excusedPct = (m.excusedCount / total) * 100;

        return (
          <div key={m.uid} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
            <div className="flex items-center justify-between gap-3 text-sm">
              <div className="min-w-0 flex items-baseline gap-2">
                <span className="font-medium text-[color:var(--ink)] whitespace-nowrap shrink-0">{m.displayName}</span>
                {m.label && (
                  <span className="text-xs text-[color:var(--moss)] truncate">{m.label}</span>
                )}
              </div>
              <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums">
                <span className="text-xs text-[color:var(--moss)] whitespace-nowrap">
                  出{m.presentCount} · 遅{m.lateCount} · 欠{m.absentCount}
                </span>
                <span className="text-sm font-semibold text-[color:var(--ink)] w-13 text-right">
                  {m.attendanceRate}%
                </span>
              </div>
            </div>
            <div className="h-2 w-full bg-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] rounded-full overflow-hidden flex">
              {m.totalSessions > 0 && (
                <>
                  <div
                    className="h-full bg-[#236e6a] transition-all duration-300"
                    style={{ width: `${presentPct}%` }}
                  />
                  <div
                    className="h-full bg-[#8a5a12] transition-all duration-300"
                    style={{ width: `${latePct}%` }}
                  />
                  <div
                    className="h-full bg-[#5ca6a4] transition-all duration-300"
                    style={{ width: `${excusedPct}%` }}
                  />
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function LiveSessionRing({
  attended,
  total,
}: {
  attended: number;
  total: number;
}) {
  const safeTotal = Math.max(1, total);
  const pct = Math.min(100, Math.round((attended / safeTotal) * 100));
  const r = 38;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;

  return (
    <div className="inline-flex items-center gap-4">
      <svg width="92" height="92" viewBox="0 0 92 92" className="shrink-0">
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke="#d4ebea"
          strokeWidth="8"
        />
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke="#236e6a"
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform="rotate(-90 46 46)"
        />
        <text
          x="46"
          y="51"
          textAnchor="middle"
          fill="#0d1b1b"
          className="text-base font-bold font-mono tabular-nums"
        >
          {pct}%
        </text>
      </svg>
      <div>
        <div className="text-xs text-[color:var(--moss)]">本日のリアルタイム出席率</div>
        <div className="text-xl font-bold text-[color:var(--ink)] font-mono tabular-nums mt-0.5">
          {attended} / {total} 名
        </div>
      </div>
    </div>
  );
}
