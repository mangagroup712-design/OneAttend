import {
  AttendanceRecord,
  AttendanceSession,
  AttendanceStatus,
  BLUEPRINT_LIMITS,
  GroupMember,
  MemberAttendanceSummary,
  ParsedQrAction,
  QrPayload,
  SessionAttendanceSummary,
} from '../types/attendance';

const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmailAddress(email: string): boolean {
  const normalized = normalizeEmail(email);
  if (normalized.length < 3 || normalized.length > BLUEPRINT_LIMITS.EMAIL_MAX) {
    return false;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

export function generateSecurityToken(length = 8): string {
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return result;
}

export function generateSafeId(prefix: string): string {
  const rand = generateSecurityToken(10).toLowerCase();
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function encodeQrPayload(groupId: string, sessionId: string, token: string): string {
  const params = new URLSearchParams({
    g: groupId,
    s: sessionId,
    t: token.toUpperCase(),
  });
  return `clubqr://v1?${params.toString()}`;
}

export function parseQrPayload(rawInput: string): QrPayload | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // 1. Custom URI scheme: clubqr://v1?g=...&s=...&t=...
  if (trimmed.startsWith('clubqr://') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const normalized = trimmed.replace(/^clubqr:\/\//, 'https://clubqr.local/');
      const url = new URL(normalized);
      const g = url.searchParams.get('g')?.trim() ?? '';
      const s = url.searchParams.get('s')?.trim() ?? '';
      const t = (url.searchParams.get('t')?.trim() ?? '').toUpperCase();
      if (isValidId(g) && isValidId(s) && /^[A-Z0-9]{6,32}$/.test(t)) {
        return { groupId: g, sessionId: s, token: t };
      }
    } catch {
      return null;
    }
  }

  // 2. Colon-separated fallback: groupId:sessionId:TOKEN
  const parts = trimmed.split(':');
  if (parts.length === 3) {
    const [g, s, rawT] = parts.map((p) => p.trim());
    const t = rawT.toUpperCase();
    if (isValidId(g) && isValidId(s) && /^[A-Z0-9]{6,32}$/.test(t)) {
      return { groupId: g, sessionId: s, token: t };
    }
  }

  return null;
}

export function isValidId(id: string): boolean {
  return id.length >= 1 && id.length <= 128 && BLUEPRINT_LIMITS.ID_REGEX.test(id);
}

export function resolveAttendanceStatus(nowMs: number, lateAfterMs: number): 'present' | 'late' {
  if (lateAfterMs > 0 && nowMs > lateAfterMs) {
    return 'late';
  }
  return 'present';
}

export function formatDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000; // Earth radius in meters
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Attendance rate considers `present` and `late` as attended; `excused` is excluded
 * from the denominator when calculating effective attendance rate unless all sessions are excused.
 */
export function calculateMemberStats(
  members: GroupMember[],
  sessions: AttendanceSession[],
  records: AttendanceRecord[],
): MemberAttendanceSummary[] {
  const totalSessions = sessions.length;
  const recordMap = new Map<string, Map<string, AttendanceRecord>>();
  for (const rec of records) {
    if (!recordMap.has(rec.uid)) {
      recordMap.set(rec.uid, new Map());
    }
    recordMap.get(rec.uid)!.set(rec.sessionId, rec);
  }

  return members.map((member) => {
    const memberRecords = recordMap.get(member.uid);
    let presentCount = 0;
    let lateCount = 0;
    let excusedCount = 0;
    let explicitAbsentCount = 0;

    if (memberRecords) {
      for (const session of sessions) {
        const rec = memberRecords.get(session.sessionId);
        if (!rec) continue;
        if (rec.status === 'present') presentCount += 1;
        else if (rec.status === 'late') lateCount += 1;
        else if (rec.status === 'excused') excusedCount += 1;
        else if (rec.status === 'absent') explicitAbsentCount += 1;
      }
    }

    const recordedCount = presentCount + lateCount + excusedCount + explicitAbsentCount;
    const unrecordedAbsent = Math.max(0, totalSessions - recordedCount);
    const absentCount = explicitAbsentCount + unrecordedAbsent;
    const denominator = Math.max(0, totalSessions - excusedCount);
    const attendanceRate =
      denominator === 0
        ? totalSessions === 0
          ? 0
          : 100
        : Math.round(((presentCount + lateCount) / denominator) * 1000) / 10;

    return {
      uid: member.uid,
      displayName: member.displayName,
      email: member.email,
      label: member.label,
      role: member.role,
      presentCount,
      lateCount,
      absentCount,
      excusedCount,
      totalSessions,
      attendanceRate,
    };
  });
}

export function calculateSessionStats(
  sessions: AttendanceSession[],
  records: AttendanceRecord[],
  memberCount: number,
): SessionAttendanceSummary[] {
  const bySession = new Map<string, AttendanceRecord[]>();
  for (const rec of records) {
    const list = bySession.get(rec.sessionId) ?? [];
    list.push(rec);
    bySession.set(rec.sessionId, list);
  }

  return sessions.map((session) => {
    const recs = bySession.get(session.sessionId) ?? [];
    let presentCount = 0;
    let lateCount = 0;
    let excusedCount = 0;
    let explicitAbsent = 0;

    for (const r of recs) {
      if (r.status === 'present') presentCount += 1;
      else if (r.status === 'late') lateCount += 1;
      else if (r.status === 'excused') excusedCount += 1;
      else if (r.status === 'absent') explicitAbsent += 1;
    }

    const totalMembers = Math.max(memberCount, recs.length);
    const unrecorded = Math.max(0, totalMembers - (presentCount + lateCount + excusedCount + explicitAbsent));
    const absentCount = explicitAbsent + unrecorded;
    const denominator = Math.max(0, totalMembers - excusedCount);
    const attendanceRate =
      denominator === 0
        ? totalMembers === 0
          ? 0
          : 100
        : Math.round(((presentCount + lateCount) / denominator) * 1000) / 10;

    return {
      sessionId: session.sessionId,
      title: session.title,
      dateKey: session.dateKey,
      status: session.status,
      presentCount,
      lateCount,
      excusedCount,
      absentCount,
      totalMembers,
      attendanceRate,
    };
  });
}

export function calculateOverallAttendanceRate(
  memberSummaries: MemberAttendanceSummary[],
): number {
  const activeMembers = memberSummaries.filter((m) => m.totalSessions > 0);
  if (activeMembers.length === 0) return 0;
  const sum = activeMembers.reduce((acc, m) => acc + m.attendanceRate, 0);
  return Math.round((sum / activeMembers.length) * 10) / 10;
}

export function sanitizeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  const trimmedStart = str.replace(/^[\t\r\n ]+/, '');
  const neutralized = /^[=+\-@]/.test(trimmedStart) ? `'${str}` : str;
  const escaped = neutralized.replace(/"/g, '""');
  return `"${escaped}"`;
}

const STATUS_LABEL_JA: Record<AttendanceStatus, string> = {
  present: '出席',
  late: '遅刻',
  absent: '欠席',
  excused: '公欠',
};

const METHOD_LABEL_JA: Record<string, string> = {
  qr: 'QRスキャン',
  manual_code: 'コード手入力',
  owner_edit: '管理者入力',
};

export function formatTimestampJa(ms: number): string {
  if (!ms) return '-';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatTimeHHMM(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatClockHHMMSS(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'] as const;

export function formatClockDateJa(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日（${WEEKDAYS_JA[date.getDay()]}）`;
}

export function getDefaultLateTimeInput(offsetMinutes = 15, now: Date = new Date()): string {
  const target = new Date(now.getTime() + offsetMinutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(target.getHours())}:${pad(target.getMinutes())}`;
}

export function parseLateTimeInputToMs(timeHHMM: string, referenceNow: Date = new Date()): number {
  const trimmed = timeHHMM.trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (!match) return 0;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const dt = new Date(
    referenceNow.getFullYear(),
    referenceNow.getMonth(),
    referenceNow.getDate(),
    hours,
    minutes,
    0,
    0,
  );
  return Math.max(0, Math.floor(dt.getTime()));
}

export function buildAttendanceCsv(
  sessions: AttendanceSession[],
  records: AttendanceRecord[],
): string {
  const sessionMap = new Map(sessions.map((s) => [s.sessionId, s]));
  const header = [
    '日付',
    '活動名',
    '氏名',
    'メールアドレス',
    'ステータス',
    '記録方法',
    '記録日時',
    'メモ',
  ];
  const sorted = [...records].sort((a, b) => b.scannedAtMs - a.scannedAtMs);
  const rows = sorted.map((rec) => {
    const sess = sessionMap.get(rec.sessionId);
    return [
      sanitizeCsvCell(rec.dateKey || sess?.dateKey || ''),
      sanitizeCsvCell(rec.sessionTitle || sess?.title || ''),
      sanitizeCsvCell(rec.memberName),
      sanitizeCsvCell(rec.memberEmail),
      sanitizeCsvCell(STATUS_LABEL_JA[rec.status] ?? rec.status),
      sanitizeCsvCell(METHOD_LABEL_JA[rec.method] ?? rec.method),
      sanitizeCsvCell(formatTimestampJa(rec.scannedAtMs)),
      sanitizeCsvCell(rec.note || ''),
    ].join(',');
  });

  return `\uFEFF${header.map(sanitizeCsvCell).join(',')}\r\n${rows.join('\r\n')}`;
}

export function buildMemberSummaryCsv(summaries: MemberAttendanceSummary[]): string {
  const header = [
    '氏名',
    'メールアドレス',
    '学年・担当',
    '権限',
    '出席',
    '遅刻',
    '公欠',
    '欠席',
    '総活動回数',
    '出席率(%)',
  ];
  const rows = summaries.map((m) =>
    [
      sanitizeCsvCell(m.displayName),
      sanitizeCsvCell(m.email),
      sanitizeCsvCell(m.label || ''),
      sanitizeCsvCell(m.role === 'owner' ? '親アカウント(管理者)' : m.role === 'sub_owner' ? '副親アカウント' : 'メンバー'),
      sanitizeCsvCell(m.presentCount),
      sanitizeCsvCell(m.lateCount),
      sanitizeCsvCell(m.excusedCount),
      sanitizeCsvCell(m.absentCount),
      sanitizeCsvCell(m.totalSessions),
      sanitizeCsvCell(m.attendanceRate),
    ].join(','),
  );

  return `\uFEFF${header.map(sanitizeCsvCell).join(',')}\r\n${rows.join('\r\n')}`;
}

export function buildInviteShareLink(appOrigin: string, inviteId: string, inviteCode: string): string {
  const url = new URL(appOrigin);
  url.searchParams.set('invite', inviteId);
  url.searchParams.set('code', inviteCode);
  return url.toString();
}

export function encodeJoinQrLink(appOrigin: string, joinToken: string): string {
  const url = new URL(appOrigin);
  url.searchParams.set('joinToken', joinToken.trim().toUpperCase());
  return url.toString();
}

export function normalizeAllowedDomain(input: string): string {
  const cleaned = input.trim().toLowerCase().replace(/^@+/, '');
  if (!cleaned) return '';
  if (cleaned.length > 120 || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned)) {
    throw new Error('許可ドメインの形式が正しくありません（例: example.com）。');
  }
  return cleaned;
}

export function parseAnyQrPayload(rawInput: string): ParsedQrAction | null {
  const trimmed = rawInput.replace(/[\u3000\s]+/g, ' ').trim();
  if (!trimmed) return null;

  // 1. Bare join token (12-32 uppercase alphanumeric characters, ignoring spaces/hyphens)
  const compactToken = trimmed.replace(/[\s\-_]+/g, '').toUpperCase();
  if (/^[A-Z0-9]{12,32}$/.test(compactToken) && !trimmed.includes(':') && !trimmed.includes('/')) {
    return { kind: 'group_join', joinToken: compactToken };
  }

  // 2. Extract URL / clubqr:// URI even if pasted inside surrounding text
  const urlMatch = trimmed.match(/(?:clubqr:\/\/|https?:\/\/)[^\s]+/i);
  const urlCandidate = urlMatch ? urlMatch[0].replace(/[.,;)\]}>」』】]+$/, '') : trimmed;

  if (/^(clubqr:\/\/|https?:\/\/)/i.test(urlCandidate)) {
    try {
      const normalized = urlCandidate.replace(/^clubqr:\/\//i, 'https://clubqr.local/');
      const url = new URL(normalized);
      const searchParams = url.searchParams;
      // Also support query params placed after # (e.g., https://.../#/?joinToken=...)
      if (url.hash && url.hash.includes('?')) {
        const hashQuery = url.hash.slice(url.hash.indexOf('?') + 1);
        const hashParams = new URLSearchParams(hashQuery);
        hashParams.forEach((v, k) => {
          if (!searchParams.has(k)) searchParams.set(k, v);
        });
      }

      const jt = (searchParams.get('joinToken') ?? searchParams.get('jt') ?? '')
        .replace(/[\s\-_]+/g, '')
        .toUpperCase();
      if (/^[A-Z0-9]{12,32}$/.test(jt)) {
        return { kind: 'group_join', joinToken: jt };
      }

      const inviteId = (searchParams.get('invite') ?? searchParams.get('i') ?? '').trim();
      const inviteCode = (searchParams.get('code') ?? searchParams.get('c') ?? '')
        .replace(/[\s-]+/g, '')
        .toUpperCase();
      if (isValidId(inviteId) && /^[A-Z0-9]{6,16}$/.test(inviteCode)) {
        return { kind: 'invite_accept', inviteId, inviteCode };
      }

      const g = (searchParams.get('g') ?? '').trim();
      const s = (searchParams.get('s') ?? '').trim();
      const t = (searchParams.get('t') ?? '').trim().toUpperCase();
      if (isValidId(g) && isValidId(s) && /^[A-Z0-9]{6,32}$/.test(t)) {
        return { kind: 'attendance', groupId: g, sessionId: s, token: t };
      }
    } catch {
      return null;
    }
  }

  // 3. Standard attendance QR payload fallback (colon-separated or direct)
  const attendance = parseQrPayload(trimmed);
  if (attendance) {
    return {
      kind: 'attendance',
      groupId: attendance.groupId,
      sessionId: attendance.sessionId,
      token: attendance.token,
    };
  }

  return null;
}

export function formatAppError(err: unknown, fallback = '処理に失敗しました。'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!raw) return fallback;

  const translatePermission = (path: string | null | undefined): string => {
    const p = path ?? '';
    if (p.startsWith('invites/')) {
      return 'この招待は別のメールアドレス宛てか、現在のGoogleアカウントでは開けません。招待されたアカウントでログインし直すか、クラス共通の招待用QRコードをご利用ください。';
    }
    if (p.startsWith('groupJoinTokens/')) {
      return '招待用QRコードの確認権限がありません。Googleアカウントでログインした状態で再度お試しください。';
    }
    if (p.includes('/sessions/') || p.includes('/attendance/')) {
      return '出席記録の権限確認に失敗しました。クラスに正しく参加しているか、ログイン中のGoogleアカウントをご確認ください。';
    }
    if (p.includes('/members/') || p.startsWith('groups/')) {
      return 'クラス参加の権限確認に失敗しました。有効な招待リンク・招待QRコードか、許可ドメイン制限をご確認ください。';
    }
    return 'アクセス権限が不足しているため操作を完了できませんでした。ログイン中のGoogleアカウントをご確認ください。';
  };

  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as {
        error?: string;
        path?: string | null;
      };
      if (parsed && typeof parsed.error === 'string') {
        const lower = parsed.error.toLowerCase();
        if (lower.includes('permission') || lower.includes('insufficient')) {
          return translatePermission(parsed.path);
        }
        if (lower.includes('offline') || lower.includes('unavailable')) {
          return 'ネットワークに接続できません。通信環境をご確認のうえ再度お試しください。';
        }
        return parsed.error;
      }
    } catch {
      // Not valid JSON, fall through
    }
  }

  const lowerRaw = raw.toLowerCase();
  if (lowerRaw.includes('permission-denied') || lowerRaw.includes('missing or insufficient permissions')) {
    return translatePermission('');
  }
  if (lowerRaw.includes('client is offline') || lowerRaw.includes('unavailable')) {
    return 'ネットワークに接続できません。通信環境をご確認のうえ再度お試しください。';
  }
  return raw;
}

