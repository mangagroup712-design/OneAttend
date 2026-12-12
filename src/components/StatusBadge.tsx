import { CheckCircle2, Clock, FileCheck2, XCircle } from 'lucide-react';
import { AttendanceStatus } from '../types/attendance';

const STATUS_META: Record<
  AttendanceStatus,
  { label: string; textClass: string; Icon: typeof CheckCircle2 }
> = {
  present: {
    label: '出席',
    textClass: 'text-[color:var(--leaf)]',
    Icon: CheckCircle2,
  },
  late: {
    label: '遅刻',
    textClass: 'text-[color:var(--warn)]',
    Icon: Clock,
  },
  excused: {
    label: '公欠',
    textClass: 'text-[color:var(--moss)]',
    Icon: FileCheck2,
  },
  absent: {
    label: '欠席',
    textClass: 'text-[color:var(--error)]',
    Icon: XCircle,
  },
};

export function StatusIndicator({ status }: { status: AttendanceStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.absent;
  const Icon = meta.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${meta.textClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}
