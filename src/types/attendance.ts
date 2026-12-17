export type MemberRole = 'owner' | 'sub_owner' | 'member';
export type InviteStatus = 'pending' | 'accepted' | 'revoked';
export type SessionStatus = 'active' | 'closed';
export type AttendanceStatus = 'present' | 'late' | 'absent' | 'excused';
export type CheckInMethod = 'qr' | 'manual_code' | 'owner_edit';

export const BLUEPRINT_LIMITS = {
  GROUP_NAME_MAX: 80,
  GROUP_DESC_MAX: 240,
  DISPLAY_NAME_MAX: 80,
  LABEL_MAX: 60,
  SESSION_TITLE_MAX: 80,
  NOTE_MAX: 200,
  EMAIL_MAX: 254,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  DATE_KEY_REGEX: /^\d{4}-\d{2}-\d{2}$/,
} as const;

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  emailVerified: boolean;
}

export interface UserMembershipIndex {
  groupId: string;
  groupName: string;
  joinedAtMs: number;
}

export interface ClubGroup {
  groupId: string;
  name: string;
  description: string;
  ownerId: string;
  ownerEmail: string;
  ownerName: string;
  subOwnerIds: string[];
  memberCount: number;
  totalSessions: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface GroupMember {
  uid: string;
  groupId: string;
  groupOwnerId: string;
  email: string;
  displayName: string;
  label: string;
  role: MemberRole;
  inviteId: string;
  photoURL?: string;
  joinedAtMs: number;
  updatedAtMs: number;
}

export interface GroupInvite {
  inviteId: string;
  groupId: string;
  groupName: string;
  groupOwnerId: string;
  email: string;
  label: string;
  status: InviteStatus;
  invitedByUid: string;
  invitedByEmail: string;
  inviteCode?: string; // Only visible to group owner via inviteSecrets or demo mode
  createdAtMs: number;
  expiresAtMs: number;
  acceptedAtMs?: number;
}

export interface AttendanceSession {
  sessionId: string;
  groupId: string;
  groupOwnerId: string;
  title: string;
  dateKey: string;
  status: SessionStatus;
  activeToken: string;
  previousToken: string;
  tokenExpiresAtMs: number;
  rotationSeconds: number;
  lateAfterMs: number;
  requireLocation: boolean;
  locationLat: number;
  locationLng: number;
  locationRadiusMeters: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AttendanceRecord {
  attendanceId: string;
  groupId: string;
  groupOwnerId: string;
  sessionId: string;
  sessionTitle: string;
  dateKey: string;
  uid: string;
  memberName: string;
  memberEmail: string;
  status: AttendanceStatus;
  method: CheckInMethod;
  scannedToken: string;
  note: string;
  scannedAtMs: number;
  updatedAtMs: number;
}

export interface QrPayload {
  groupId: string;
  sessionId: string;
  token: string;
}

export interface MemberAttendanceSummary {
  uid: string;
  displayName: string;
  email: string;
  label: string;
  role: MemberRole;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
  totalSessions: number;
  attendanceRate: number; // 0..100 integer/1-decimal
}

export interface SessionAttendanceSummary {
  sessionId: string;
  title: string;
  dateKey: string;
  status: SessionStatus;
  presentCount: number;
  lateCount: number;
  excusedCount: number;
  absentCount: number;
  totalMembers: number;
  attendanceRate: number;
}

export interface GroupJoinToken {
  joinToken: string;
  groupId: string;
  groupName: string;
  groupOwnerId: string;
  enabled: boolean;
  allowedDomain: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

export interface EmailDeliveryResult {
  delivered: boolean;
  configured: boolean;
  provider?: 'resend' | 'smtp' | 'demo';
  message?: string;
  error?: string;
}

export type ParsedQrAction =
  | { kind: 'attendance'; groupId: string; sessionId: string; token: string }
  | { kind: 'group_join'; joinToken: string }
  | { kind: 'invite_accept'; inviteId: string; inviteCode: string };

