import {
  AttendanceRecord,
  AttendanceSession,
  ClubGroup,
  GroupInvite,
  GroupJoinToken,
  GroupMember,
  UserProfile,
} from '../types/attendance';
import { formatDateKey, generateSecurityToken } from '../utils/attendanceLogic';

export interface DemoPersona {
  id: string;
  label: string;
  user: UserProfile;
}

export const DEMO_PERSONAS: DemoPersona[] = [
  {
    id: 'owner',
    label: '親アカウント（顧問・管理者）',
    user: {
      uid: 'demo_owner_1',
      email: 'advisor@example.com',
      displayName: '顧問アカウント',
      emailVerified: true,
    },
  },
  {
    id: 'sub_owner',
    label: '副親アカウント（部員 A）',
    user: {
      uid: 'demo_member_1',
      email: 'member1@example.com',
      displayName: '部員 A',
      emailVerified: true,
    },
  },
  {
    id: 'student',
    label: '部員アカウント（メンバー A）',
    user: {
      uid: 'demo_member_1',
      email: 'member1@example.com',
      displayName: '部員 A',
      emailVerified: true,
    },
  },
  {
    id: 'invited',
    label: '招待されたアカウント（新規参加）',
    user: {
      uid: 'demo_invited_1',
      email: 'invited@example.com',
      displayName: '招待ユーザー',
      emailVerified: true,
    },
  },
];

export interface DemoState {
  activePersonaId: string;
  groups: ClubGroup[];
  membersByGroup: Record<string, GroupMember[]>;
  sessionsByGroup: Record<string, AttendanceSession[]>;
  recordsByGroup: Record<string, AttendanceRecord[]>;
  invites: GroupInvite[];
  joinTokensByGroup: Record<string, GroupJoinToken>;
}

export function createInitialDemoState(): DemoState {
  const now = Date.now();
  const day = 86400_000;
  const groupId = 'grp_brass_band_2026';
  const ownerUid = 'demo_owner_1';

  const group: ClubGroup = {
    groupId,
    name: '吹奏楽部（デモ）',
    description: '放課後練習・合宿・コンクール前練習の出欠管理グループ',
    ownerId: ownerUid,
    ownerEmail: 'advisor@example.com',
    ownerName: '顧問アカウント',
    subOwnerIds: ['demo_member_1'],
    memberCount: 7,
    totalSessions: 6,
    createdAtMs: now - 25 * day,
    updatedAtMs: now,
  };

  const members: GroupMember[] = [
    {
      uid: ownerUid,
      groupId,
      groupOwnerId: ownerUid,
      email: 'advisor@example.com',
      displayName: '顧問アカウント',
      label: '顧問',
      role: 'owner',
      inviteId: 'owner_bootstrap',
      joinedAtMs: now - 25 * day,
      updatedAtMs: now - 25 * day,
    },
    {
      uid: 'demo_member_1',
      groupId,
      groupOwnerId: ownerUid,
      email: 'member1@example.com',
      displayName: '部員 A',
      label: '2年・パートA',
      role: 'sub_owner',
      inviteId: 'inv_seed_1',
      joinedAtMs: now - 24 * day,
      updatedAtMs: now - 24 * day,
    },
    {
      uid: 'demo_member_2',
      groupId,
      groupOwnerId: ownerUid,
      email: 'member2@example.com',
      displayName: '部員 B',
      label: '2年・パートB',
      role: 'member',
      inviteId: 'inv_seed_2',
      joinedAtMs: now - 24 * day,
      updatedAtMs: now - 24 * day,
    },
    {
      uid: 'demo_member_3',
      groupId,
      groupOwnerId: ownerUid,
      email: 'member3@example.com',
      displayName: '部員 C',
      label: '3年・パートC',
      role: 'member',
      inviteId: 'inv_seed_3',
      joinedAtMs: now - 24 * day,
      updatedAtMs: now - 24 * day,
    },
    {
      uid: 'demo_member_4',
      groupId,
      groupOwnerId: ownerUid,
      email: 'member4@example.com',
      displayName: '部員 D',
      label: '1年・パートD',
      role: 'member',
      inviteId: 'inv_seed_4',
      joinedAtMs: now - 20 * day,
      updatedAtMs: now - 20 * day,
    },
    {
      uid: 'demo_member_5',
      groupId,
      groupOwnerId: ownerUid,
      email: 'member5@example.com',
      displayName: '部員 E',
      label: '2年・パートE',
      role: 'member',
      inviteId: 'inv_seed_5',
      joinedAtMs: now - 20 * day,
      updatedAtMs: now - 20 * day,
    },
    {
      uid: 'demo_member_6',
      groupId,
      groupOwnerId: ownerUid,
      email: 'member6@example.com',
      displayName: '部員 F',
      label: '1年・パートF',
      role: 'member',
      inviteId: 'inv_seed_6',
      joinedAtMs: now - 18 * day,
      updatedAtMs: now - 18 * day,
    },
  ];

  const todayKey = formatDateKey(new Date(now));
  const sessionDefs = [
    { id: 'sess_1', title: '基礎合奏・パート練', offsetDays: 14, active: false },
    { id: 'sess_2', title: '木曜 放課後合奏', offsetDays: 11, active: false },
    { id: 'sess_3', title: '土曜 午前ホール練習', offsetDays: 9, active: false },
    { id: 'sess_4', title: '火曜 放課後パート練', offsetDays: 5, active: false },
    { id: 'sess_5', title: '金曜 曲目通し練習', offsetDays: 2, active: false },
    { id: 'sess_6', title: '本日の放課後練習', offsetDays: 0, active: true },
  ];

  const sessions: AttendanceSession[] = sessionDefs.map((s) => {
    const createdAtMs = now - s.offsetDays * day;
    const dateKey = s.offsetDays === 0 ? todayKey : formatDateKey(new Date(createdAtMs));
    return {
      sessionId: s.id,
      groupId,
      groupOwnerId: ownerUid,
      title: s.title,
      dateKey,
      status: s.active ? 'active' : 'closed',
      activeToken: s.active ? 'DEMOQR88' : generateSecurityToken(8),
      previousToken: '',
      tokenExpiresAtMs: s.active ? now + 30_000 : createdAtMs + 3600_000,
      rotationSeconds: 30,
      lateAfterMs: s.active ? now + 20 * 60_000 : 0,
      requireLocation: false,
      locationLat: 35.0,
      locationLng: 139.0,
      locationRadiusMeters: 150,
      createdAtMs,
      updatedAtMs: now,
    };
  });

  // Deterministic attendance matrix for realistic charts
  const matrix: Record<string, ('present' | 'late' | 'absent' | 'excused')[]> = {
    demo_owner_1: ['present', 'present', 'present', 'present', 'present', 'present'],
    demo_member_1: ['present', 'present', 'late', 'present', 'present'],
    demo_member_2: ['present', 'late', 'present', 'present', 'present', 'present'],
    demo_member_3: ['present', 'present', 'present', 'excused', 'present', 'present'],
    demo_member_4: ['present', 'absent', 'late', 'present', 'present', 'late'],
    demo_member_5: ['present', 'present', 'present', 'present', 'absent', 'present'],
    demo_member_6: ['late', 'present', 'absent', 'present', 'present'],
  };

  const records: AttendanceRecord[] = [];
  for (const m of members) {
    const row = matrix[m.uid] ?? [];
    row.forEach((status, idx) => {
      const sess = sessions[idx];
      if (!sess) return;
      const scannedAtMs = sess.createdAtMs + (status === 'late' ? 18 * 60_000 : 4 * 60_000);
      records.push({
        attendanceId: `${sess.sessionId}_${m.uid}`,
        groupId,
        groupOwnerId: ownerUid,
        sessionId: sess.sessionId,
        sessionTitle: sess.title,
        dateKey: sess.dateKey,
        uid: m.uid,
        memberName: m.displayName,
        memberEmail: m.email,
        status,
        method: status === 'excused' || status === 'absent' ? 'owner_edit' : 'qr',
        scannedToken: sess.activeToken,
        note: status === 'excused' ? '公欠届提出済' : '',
        scannedAtMs,
        updatedAtMs: scannedAtMs,
      });
    });
  }

  const invites: GroupInvite[] = [
    {
      inviteId: 'inv_demo_pending',
      groupId,
      groupName: group.name,
      groupOwnerId: ownerUid,
      email: 'invited@example.com',
      label: '1年・新規パート',
      status: 'pending',
      invitedByUid: ownerUid,
      invitedByEmail: 'advisor@example.com',
      inviteCode: 'BRASS6',
      createdAtMs: now - 3600_000,
      expiresAtMs: now + 7 * day,
    },
  ];

  const group2Id = 'grp_woodwind_ensemble';
  const group2: ClubGroup = {
    groupId: group2Id,
    name: 'アンサンブルクラス（デモ）',
    description: '選抜メンバー向けの朝練・放課後特訓',
    ownerId: ownerUid,
    ownerEmail: 'advisor@example.com',
    ownerName: '顧問アカウント',
    subOwnerIds: [],
    memberCount: 4,
    totalSessions: 2,
    createdAtMs: now - 10 * day,
    updatedAtMs: now,
  };

  const group2Members: GroupMember[] = [
    { ...members[0], groupId: group2Id },
    { ...members[1], groupId: group2Id, role: 'member' as const },
    { ...members[3], groupId: group2Id },
    { ...members[5], groupId: group2Id },
  ];

  const group2Sessions: AttendanceSession[] = [
    {
      sessionId: 'sess_ww_1',
      groupId: group2Id,
      groupOwnerId: ownerUid,
      title: 'アンコン朝練',
      dateKey: formatDateKey(new Date(now - 3 * day)),
      status: 'closed',
      activeToken: generateSecurityToken(8),
      previousToken: '',
      tokenExpiresAtMs: now - 3 * day + 3600_000,
      rotationSeconds: 30,
      lateAfterMs: 0,
      requireLocation: false,
      locationLat: 35.0,
      locationLng: 139.0,
      locationRadiusMeters: 150,
      createdAtMs: now - 3 * day,
      updatedAtMs: now - 3 * day,
    },
    {
      sessionId: 'sess_ww_2',
      groupId: group2Id,
      groupOwnerId: ownerUid,
      title: '曲合わせリハーサル',
      dateKey: formatDateKey(new Date(now - 1 * day)),
      status: 'closed',
      activeToken: generateSecurityToken(8),
      previousToken: '',
      tokenExpiresAtMs: now - 1 * day + 3600_000,
      rotationSeconds: 30,
      lateAfterMs: 0,
      requireLocation: false,
      locationLat: 35.0,
      locationLng: 139.0,
      locationRadiusMeters: 150,
      createdAtMs: now - 1 * day,
      updatedAtMs: now - 1 * day,
    },
  ];

  const group2Records: AttendanceRecord[] = group2Members.flatMap((m) =>
    group2Sessions.map((sess) => ({
      attendanceId: `${sess.sessionId}_${m.uid}`,
      groupId: group2Id,
      groupOwnerId: ownerUid,
      sessionId: sess.sessionId,
      sessionTitle: sess.title,
      dateKey: sess.dateKey,
      uid: m.uid,
      memberName: m.displayName,
      memberEmail: m.email,
      status: 'present' as const,
      method: 'qr' as const,
      scannedToken: sess.activeToken,
      note: '',
      scannedAtMs: sess.createdAtMs + 180_000,
      updatedAtMs: sess.createdAtMs + 180_000,
    })),
  );

  const joinTokensByGroup: Record<string, GroupJoinToken> = {
    [groupId]: {
      joinToken: 'BRASSJOIN2026A1B',
      groupId,
      groupName: group.name,
      groupOwnerId: ownerUid,
      enabled: true,
      allowedDomain: 'example.com',
      createdAtMs: now - 2 * day,
      expiresAtMs: now + 7 * day,
      updatedAtMs: now - 2 * day,
    },
    [group2Id]: {
      joinToken: 'WOODWIND2026C3D4',
      groupId: group2Id,
      groupName: group2.name,
      groupOwnerId: ownerUid,
      enabled: true,
      allowedDomain: 'example.com',
      createdAtMs: now - 1 * day,
      expiresAtMs: now + 7 * day,
      updatedAtMs: now - 1 * day,
    },
  };

  return {
    activePersonaId: 'owner',
    groups: [group, group2],
    membersByGroup: { [groupId]: members, [group2Id]: group2Members },
    sessionsByGroup: { [groupId]: sessions, [group2Id]: group2Sessions },
    recordsByGroup: { [groupId]: records, [group2Id]: group2Records },
    invites,
    joinTokensByGroup,
  };
}
