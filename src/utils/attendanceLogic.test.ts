import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAttendanceCsv,
  buildMemberSummaryCsv,
  calculateDistanceMeters,
  calculateMemberStats,
  calculateOverallAttendanceRate,
  calculateSessionStats,
  encodeJoinQrLink,
  encodeQrPayload,
  formatAppError,
  formatClockDateJa,
  formatClockHHMMSS,
  formatTimeHHMM,
  generateSecurityToken,
  getDefaultLateTimeInput,
  isValidEmailAddress,
  normalizeAllowedDomain,
  normalizeEmail,
  parseAnyQrPayload,
  parseLateTimeInputToMs,
  parseQrPayload,
  resolveAttendanceStatus,
  sanitizeCsvCell,
} from './attendanceLogic';
import { AttendanceRecord, AttendanceSession, GroupMember } from '../types/attendance';

test('generateSecurityToken generates uppercase alphanumeric tokens of requested length', () => {
  const tok = generateSecurityToken(8);
  assert.equal(tok.length, 8);
  assert.match(tok, /^[A-Z0-9]{8}$/);
});

test('encodeQrPayload and parseQrPayload round-trip cleanly', () => {
  const encoded = encodeQrPayload('grp_123', 'sess_abc', 'XK92MP4A');
  assert.equal(encoded, 'clubqr://v1?g=grp_123&s=sess_abc&t=XK92MP4A');
  const parsed = parseQrPayload(encoded);
  assert.deepEqual(parsed, {
    groupId: 'grp_123',
    sessionId: 'sess_abc',
    token: 'XK92MP4A',
  });
});

test('parseQrPayload accepts colon-separated fallback and rejects malformed strings', () => {
  assert.deepEqual(parseQrPayload('grp_1:sess_2:ab12cd'), {
    groupId: 'grp_1',
    sessionId: 'sess_2',
    token: 'AB12CD',
  });
  assert.equal(parseQrPayload('random-invalid-text'), null);
  assert.equal(parseQrPayload('clubqr://v1?g=../bad&s=sess_1&t=ABCDEF'), null);
});

test('resolveAttendanceStatus respects lateAfterMs cutoff', () => {
  assert.equal(resolveAttendanceStatus(1000, 0), 'present');
  assert.equal(resolveAttendanceStatus(1000, 1500), 'present');
  assert.equal(resolveAttendanceStatus(1600, 1500), 'late');
});

test('calculateMemberStats and calculateSessionStats compute accurate rates excluding excused from denominator', () => {
  const members: GroupMember[] = [
    {
      uid: 'u1',
      groupId: 'g1',
      groupOwnerId: 'u1',
      email: 'owner@example.com',
      displayName: '顧問ユーザー',
      label: '顧問',
      role: 'owner',
      inviteId: 'owner_bootstrap',
      joinedAtMs: 1,
      updatedAtMs: 1,
    },
    {
      uid: 'u2',
      groupId: 'g1',
      groupOwnerId: 'u1',
      email: 'member1@example.com',
      displayName: '部員A',
      label: '2年',
      role: 'member',
      inviteId: 'inv1',
      joinedAtMs: 1,
      updatedAtMs: 1,
    },
  ];
  const sessions: AttendanceSession[] = [
    {
      sessionId: 's1',
      groupId: 'g1',
      groupOwnerId: 'u1',
      title: '火曜練習',
      dateKey: '2026-11-24',
      status: 'closed',
      activeToken: 'ABCDEF',
      previousToken: '',
      tokenExpiresAtMs: 999999,
      rotationSeconds: 30,
      lateAfterMs: 0,
      requireLocation: false,
      locationLat: 0,
      locationLng: 0,
      locationRadiusMeters: 150,
      createdAtMs: 100,
      updatedAtMs: 100,
    },
    {
      sessionId: 's2',
      groupId: 'g1',
      groupOwnerId: 'u1',
      title: '木曜練習',
      dateKey: '2026-11-26',
      status: 'active',
      activeToken: 'XYZ123',
      previousToken: '',
      tokenExpiresAtMs: 999999,
      rotationSeconds: 30,
      lateAfterMs: 0,
      requireLocation: false,
      locationLat: 0,
      locationLng: 0,
      locationRadiusMeters: 150,
      createdAtMs: 200,
      updatedAtMs: 200,
    },
  ];
  const records: AttendanceRecord[] = [
    {
      attendanceId: 's1_u1',
      groupId: 'g1',
      groupOwnerId: 'u1',
      sessionId: 's1',
      sessionTitle: '火曜練習',
      dateKey: '2026-11-24',
      uid: 'u1',
      memberName: '顧問ユーザー',
      memberEmail: 'owner@example.com',
      status: 'present',
      method: 'owner_edit',
      scannedToken: '',
      note: '',
      scannedAtMs: 100,
      updatedAtMs: 100,
    },
    {
      attendanceId: 's1_u2',
      groupId: 'g1',
      groupOwnerId: 'u1',
      sessionId: 's1',
      sessionTitle: '火曜練習',
      dateKey: '2026-11-24',
      uid: 'u2',
      memberName: '部員A',
      memberEmail: 'member1@example.com',
      status: 'late',
      method: 'qr',
      scannedToken: 'ABCDEF',
      note: '',
      scannedAtMs: 110,
      updatedAtMs: 110,
    },
    {
      attendanceId: 's2_u2',
      groupId: 'g1',
      groupOwnerId: 'u1',
      sessionId: 's2',
      sessionTitle: '木曜練習',
      dateKey: '2026-11-26',
      uid: 'u2',
      memberName: '部員A',
      memberEmail: 'member1@example.com',
      status: 'excused',
      method: 'owner_edit',
      scannedToken: '',
      note: '模試のため公欠',
      scannedAtMs: 210,
      updatedAtMs: 210,
    },
  ];

  const memberStats = calculateMemberStats(members, sessions, records);
  assert.equal(memberStats[0].presentCount, 1);
  assert.equal(memberStats[0].absentCount, 1);
  assert.equal(memberStats[0].attendanceRate, 50);

  // u2 has 1 late + 1 excused -> 1 attended out of (2 - 1) = 100%
  assert.equal(memberStats[1].lateCount, 1);
  assert.equal(memberStats[1].excusedCount, 1);
  assert.equal(memberStats[1].attendanceRate, 100);
  assert.equal(calculateOverallAttendanceRate(memberStats), 75);

  const sessionStats = calculateSessionStats(sessions, records, 2);
  assert.equal(sessionStats[0].presentCount, 1);
  assert.equal(sessionStats[0].lateCount, 1);
  assert.equal(sessionStats[0].attendanceRate, 100);
  assert.equal(sessionStats[1].excusedCount, 1);
  assert.equal(sessionStats[1].absentCount, 1);
  assert.equal(sessionStats[1].attendanceRate, 0);
});

test('sanitizeCsvCell prevents formula injection and CSV builders include UTF-8 BOM', () => {
  assert.equal(sanitizeCsvCell('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"');
  assert.equal(sanitizeCsvCell('顧問 "テスト"'), '"顧問 ""テスト"""');

  const csv = buildAttendanceCsv([], []);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"日付","活動名","氏名"'));

  const summaryCsv = buildMemberSummaryCsv([]);
  assert.ok(summaryCsv.startsWith('\uFEFF'));
  assert.ok(summaryCsv.includes('"出席率(%)"'));
});

test('calculateDistanceMeters and email helpers behave accurately', () => {
  assert.equal(calculateDistanceMeters(35.0, 139.0, 35.0, 139.0), 0);
  const dist = calculateDistanceMeters(35.0, 139.0, 35.001, 139.0);
  assert.ok(dist > 100 && dist < 120);

  assert.equal(normalizeEmail(' TestUser@Example.COM '), 'testuser@example.com');
  assert.equal(isValidEmailAddress('testuser@example.com'), true);
  assert.equal(isValidEmailAddress('not-an-email'), false);
});

test('parseAnyQrPayload handles attendance, group join QR, and individual invite QR payloads', () => {
  assert.deepEqual(parseAnyQrPayload('clubqr://v1?g=grp_1&s=sess_2&t=ABCD1234'), {
    kind: 'attendance',
    groupId: 'grp_1',
    sessionId: 'sess_2',
    token: 'ABCD1234',
  });

  const joinUrl = encodeJoinQrLink('https://1attend.max7.work', 'JOIN9X4K2M8P7Q3R');
  assert.deepEqual(parseAnyQrPayload(joinUrl), {
    kind: 'group_join',
    joinToken: 'JOIN9X4K2M8P7Q3R',
  });
  assert.deepEqual(parseAnyQrPayload('join9x4k2m8p7q3r'), {
    kind: 'group_join',
    joinToken: 'JOIN9X4K2M8P7Q3R',
  });

  assert.deepEqual(
    parseAnyQrPayload('https://1attend.max7.work/?invite=inv_abc123&code=BRASS6'),
    {
      kind: 'invite_accept',
      inviteId: 'inv_abc123',
      inviteCode: 'BRASS6',
    },
  );
  assert.deepEqual(
    parseAnyQrPayload('招待リンクはこちら https://1attend.max7.work/?joinToken=JOIN9X4K2M8P7Q3R です。'),
    {
      kind: 'group_join',
      joinToken: 'JOIN9X4K2M8P7Q3R',
    },
  );
  assert.deepEqual(parseAnyQrPayload('JOIN-9X4K-2M8P-7Q3R'), {
    kind: 'group_join',
    joinToken: 'JOIN9X4K2M8P7Q3R',
  });
  assert.deepEqual(
    parseAnyQrPayload('https://1attend.max7.work/#/?joinToken=JOIN9X4K2M8P7Q3R'),
    {
      kind: 'group_join',
      joinToken: 'JOIN9X4K2M8P7Q3R',
    },
  );
  assert.equal(parseAnyQrPayload('invalid'), null);
});

test('normalizeAllowedDomain cleans leading @ and validates domain syntax', () => {
  assert.equal(normalizeAllowedDomain(''), '');
  assert.equal(normalizeAllowedDomain(' @Example.COM '), 'example.com');
  assert.throws(() => normalizeAllowedDomain('bad domain'), /許可ドメイン/);
});

test('formatAppError translates FirestoreErrorInfo JSON and permission errors cleanly', () => {
  const jsonErr = new Error(
    JSON.stringify({
      error: 'Missing or insufficient permissions.',
      operationType: 'get',
      path: 'groups/g1/members/u1',
    }),
  );
  assert.match(formatAppError(jsonErr), /クラス参加の権限確認/);

  const inviteErr = new Error(
    JSON.stringify({
      error: 'FirebaseError: Missing or insufficient permissions.',
      operationType: 'get',
      path: 'invites/inv_123',
    }),
  );
  assert.match(formatAppError(inviteErr), /別のメールアドレス宛て/);

  const sessionErr = new Error(
    JSON.stringify({
      error: 'FirebaseError: Missing or insufficient permissions.',
      operationType: 'get',
      path: 'groups/g1/sessions/s1',
    }),
  );
  assert.match(formatAppError(sessionErr), /出席記録の権限確認/);

  const attendanceErr = new Error(
    JSON.stringify({
      error: 'Missing or insufficient permissions.',
      operationType: 'get',
      path: 'groups/g1/attendance/s1_u1',
    }),
  );
  assert.match(formatAppError(attendanceErr), /出席記録の権限確認/);

  assert.match(formatAppError(new Error('Missing or insufficient permissions.')), /アクセス権限が不足/);
  assert.equal(formatAppError(new Error('通常のエラーメッセージ')), '通常のエラーメッセージ');
});

test('clock formatting and HH:MM late cutoff parsing helpers work accurately', () => {
  const ref = new Date(2026, 11, 16, 16, 5, 9);
  assert.equal(formatClockHHMMSS(ref), '16:05:09');
  assert.equal(formatClockDateJa(ref), '2026年12月16日（水）');
  assert.equal(getDefaultLateTimeInput(15, ref), '16:20');

  const cutoffMs = parseLateTimeInputToMs('16:30', ref);
  assert.equal(formatTimeHHMM(cutoffMs), '16:30');
  assert.equal(resolveAttendanceStatus(cutoffMs - 1000, cutoffMs), 'present');
  assert.equal(resolveAttendanceStatus(cutoffMs + 1000, cutoffMs), 'late');
  assert.equal(parseLateTimeInputToMs('invalid', ref), 0);
  assert.equal(parseLateTimeInputToMs('', ref), 0);
});
