import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  Unsubscribe,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  AttendanceRecord,
  AttendanceSession,
  AttendanceStatus,
  BLUEPRINT_LIMITS,
  CheckInMethod,
  ClubGroup,
  GroupInvite,
  GroupJoinToken,
  GroupMember,
  UserMembershipIndex,
  UserProfile,
} from '../types/attendance';
import {
  calculateDistanceMeters,
  formatDateKey,
  generateSafeId,
  generateSecurityToken,
  normalizeAllowedDomain,
  normalizeEmail,
  resolveAttendanceStatus,
} from '../utils/attendanceLogic';

function tsToMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'object' && val !== null && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number') return val;
  return 0;
}

function sanitizePhotoUrl(url?: string): string {
  const trimmed = (url ?? '').trim();
  if (trimmed.startsWith('https://') && trimmed.length <= 500) {
    return trimmed;
  }
  return '';
}

function mapGroupDocData(groupId: string, d: Record<string, unknown>): ClubGroup {
  return {
    groupId: String(d.groupId ?? groupId),
    name: String(d.name ?? ''),
    description: String(d.description ?? ''),
    ownerId: String(d.ownerId ?? ''),
    ownerEmail: String(d.ownerEmail ?? ''),
    ownerName: String(d.ownerName ?? ''),
    subOwnerIds: Array.isArray(d.subOwnerIds) ? d.subOwnerIds.filter((x): x is string => typeof x === 'string') : [],
    memberCount: Number(d.memberCount ?? 0),
    totalSessions: Number(d.totalSessions ?? 0),
    createdAtMs: tsToMs(d.createdAt),
    updatedAtMs: tsToMs(d.updatedAt),
  };
}

export function subscribeUserMemberships(
  uid: string,
  onData: (items: UserMembershipIndex[]) => void,
): Unsubscribe {
  const path = `users/${uid}/memberships`;
  return onSnapshot(
    collection(db, 'users', uid, 'memberships'),
    (snap) => {
      const list: UserMembershipIndex[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          groupId: String(data.groupId ?? d.id),
          groupName: String(data.groupName ?? ''),
          joinedAtMs: tsToMs(data.joinedAt),
        };
      });
      list.sort((a, b) => b.joinedAtMs - a.joinedAtMs);
      onData(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeOwnedGroups(
  ownerUid: string,
  onData: (groups: ClubGroup[]) => void,
): Unsubscribe {
  const path = 'groups';
  const q = query(collection(db, 'groups'), where('ownerId', '==', ownerUid));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((docSnap) => mapGroupDocData(docSnap.id, docSnap.data()));
      list.sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeGroup(
  groupId: string,
  onData: (group: ClubGroup | null) => void,
  onPermissionDenied?: () => void,
): Unsubscribe {
  const path = `groups/${groupId}`;
  return onSnapshot(
    doc(db, 'groups', groupId),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(mapGroupDocData(snap.id, snap.data()));
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (onPermissionDenied && (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions'))) {
        onPermissionDenied();
        return;
      }
      handleFirestoreError(err, OperationType.GET, path);
    },
  );
}

export async function verifyMemberExistsOnServer(groupId: string, uid: string): Promise<boolean | null> {
  try {
    const snap = await getDocFromServer(doc(db, 'groups', groupId, 'members', uid));
    return snap.exists();
  } catch {
    return null;
  }
}

export async function fetchGroupByIdSafe(groupId: string): Promise<ClubGroup | null> {
  try {
    const snap = await getDoc(doc(db, 'groups', groupId));
    if (!snap.exists()) return null;
    return mapGroupDocData(snap.id, snap.data());
  } catch {
    return null;
  }
}

export async function ensureMembershipIndexInFirestore(
  uid: string,
  groupId: string,
  groupName: string,
): Promise<void> {
  const ref = doc(db, 'users', uid, 'memberships', groupId);
  const cleanName = groupName.trim().slice(0, BLUEPRINT_LIMITS.GROUP_NAME_MAX) || 'クラス';
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        groupId,
        groupName: cleanName,
        joinedAt: serverTimestamp(),
      });
    } else if (String(snap.data().groupName ?? '') !== cleanName) {
      await updateDoc(ref, {
        groupName: cleanName,
      });
    }
  } catch {
    // Non-fatal repair attempt
  }
}

export function subscribeActiveSessionForGroup(
  groupId: string,
  ownerUid: string,
  onData: (hasActive: boolean) => void,
): Unsubscribe {
  const path = `groups/${groupId}/sessions`;
  const q = query(
    collection(db, 'groups', groupId, 'sessions'),
    where('groupOwnerId', '==', ownerUid),
  );
  return onSnapshot(
    q,
    (snap) => {
      const hasActive = snap.docs.some((d) => d.data().status === 'active');
      onData(hasActive);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeMyMemberProfile(
  groupId: string,
  uid: string,
  onData: (member: GroupMember | null) => void,
): Unsubscribe {
  const path = `groups/${groupId}/members/${uid}`;
  return onSnapshot(
    doc(db, 'groups', groupId, 'members', uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const d = snap.data();
      onData({
        uid: String(d.uid ?? uid),
        groupId: String(d.groupId ?? groupId),
        groupOwnerId: String(d.groupOwnerId ?? ''),
        email: String(d.email ?? ''),
        displayName: String(d.displayName ?? ''),
        label: String(d.label ?? ''),
        role: d.role === 'owner' || d.role === 'sub_owner' ? d.role : 'member',
        inviteId: String(d.inviteId ?? ''),
        photoURL: typeof d.photoURL === 'string' && d.photoURL ? d.photoURL : undefined,
        joinedAtMs: tsToMs(d.joinedAt),
        updatedAtMs: tsToMs(d.updatedAt),
      });
    },
    (err) => handleFirestoreError(err, OperationType.GET, path),
  );
}

export async function syncMyMemberProfileInFirestore(
  groupId: string,
  user: UserProfile,
  currentMember: GroupMember,
): Promise<void> {
  const cleanName = (
    user.displayName?.trim() ||
    normalizeEmail(user.email).split('@')[0] ||
    currentMember.displayName
  ).slice(0, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);
  const cleanPhoto = sanitizePhotoUrl(user.photoURL);
  const currentPhoto = currentMember.photoURL ?? '';
  if (cleanName === currentMember.displayName && cleanPhoto === currentPhoto) {
    return;
  }
  try {
    await updateDoc(doc(db, 'groups', groupId, 'members', user.uid), {
      displayName: cleanName,
      photoURL: cleanPhoto,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal profile sync
  }
}

export function subscribeGroupMembersAsOwner(
  groupId: string,
  ownerUid: string,
  onData: (members: GroupMember[]) => void,
): Unsubscribe {
  const path = `groups/${groupId}/members`;
  const q = query(collection(db, 'groups', groupId, 'members'), where('groupOwnerId', '==', ownerUid));
  return onSnapshot(
    q,
    (snap) => {
      const members: GroupMember[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          uid: String(d.uid ?? docSnap.id),
          groupId: String(d.groupId ?? groupId),
          groupOwnerId: String(d.groupOwnerId ?? ''),
          email: String(d.email ?? ''),
          displayName: String(d.displayName ?? ''),
          label: String(d.label ?? ''),
          role: d.role === 'owner' || d.role === 'sub_owner' ? d.role : 'member',
          inviteId: String(d.inviteId ?? ''),
          photoURL: typeof d.photoURL === 'string' && d.photoURL ? d.photoURL : undefined,
          joinedAtMs: tsToMs(d.joinedAt),
          updatedAtMs: tsToMs(d.updatedAt),
        };
      });
      const roleRank = (r: string) => (r === 'owner' ? 0 : r === 'sub_owner' ? 1 : 2);
      members.sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.displayName.localeCompare(b.displayName, 'ja'));
      onData(members);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeGroupSessionsAsOwner(
  groupId: string,
  ownerUid: string,
  onData: (sessions: AttendanceSession[]) => void,
): Unsubscribe {
  const path = `groups/${groupId}/sessions`;
  const q = query(collection(db, 'groups', groupId, 'sessions'), where('groupOwnerId', '==', ownerUid));
  return onSnapshot(
    q,
    (snap) => {
      const sessions: AttendanceSession[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          sessionId: String(d.sessionId ?? docSnap.id),
          groupId: String(d.groupId ?? groupId),
          groupOwnerId: String(d.groupOwnerId ?? ''),
          title: String(d.title ?? ''),
          dateKey: String(d.dateKey ?? ''),
          status: d.status === 'active' ? 'active' : 'closed',
          activeToken: String(d.activeToken ?? ''),
          previousToken: String(d.previousToken ?? ''),
          tokenExpiresAtMs: tsToMs(d.tokenExpiresAt),
          rotationSeconds: Number(d.rotationSeconds ?? 30),
          lateAfterMs: Number(d.lateAfterMs ?? 0),
          requireLocation: Boolean(d.requireLocation),
          locationLat: Number(d.locationLat ?? 0),
          locationLng: Number(d.locationLng ?? 0),
          locationRadiusMeters: Number(d.locationRadiusMeters ?? 150),
          createdAtMs: tsToMs(d.createdAt),
          updatedAtMs: tsToMs(d.updatedAt),
        };
      });
      sessions.sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(sessions);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeAttendanceRecords(
  groupId: string,
  uid: string,
  canManage: boolean,
  groupOwnerId: string,
  onData: (records: AttendanceRecord[]) => void,
): Unsubscribe {
  const path = `groups/${groupId}/attendance`;
  const q = canManage
    ? query(collection(db, 'groups', groupId, 'attendance'), where('groupOwnerId', '==', groupOwnerId))
    : query(collection(db, 'groups', groupId, 'attendance'), where('uid', '==', uid));

  return onSnapshot(
    q,
    (snap) => {
      const records: AttendanceRecord[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          attendanceId: String(d.attendanceId ?? docSnap.id),
          groupId: String(d.groupId ?? groupId),
          groupOwnerId: String(d.groupOwnerId ?? ''),
          sessionId: String(d.sessionId ?? ''),
          sessionTitle: String(d.sessionTitle ?? ''),
          dateKey: String(d.dateKey ?? ''),
          uid: String(d.uid ?? ''),
          memberName: String(d.memberName ?? ''),
          memberEmail: String(d.memberEmail ?? ''),
          status: (d.status as AttendanceStatus) || 'present',
          method: (d.method as CheckInMethod) || 'qr',
          scannedToken: String(d.scannedToken ?? ''),
          note: String(d.note ?? ''),
          scannedAtMs: tsToMs(d.scannedAt),
          updatedAtMs: tsToMs(d.updatedAt),
        };
      });
      records.sort((a, b) => b.scannedAtMs - a.scannedAtMs);
      onData(records);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeGroupInvitesAsOwner(
  groupId: string,
  ownerUid: string,
  onData: (invites: GroupInvite[]) => void,
): Unsubscribe {
  const path = 'invites';
  const q = query(
    collection(db, 'invites'),
    where('groupOwnerId', '==', ownerUid),
  );
  return onSnapshot(
    q,
    async (snap) => {
      const groupDocs = snap.docs.filter((docSnap) => String(docSnap.data().groupId ?? '') === groupId);
      const secretMap = new Map<string, string>();
      try {
        const secretsSnap = await getDocs(
          query(collection(db, 'groups', groupId, 'inviteSecrets'), where('groupOwnerId', '==', ownerUid)),
        );
        for (const sDoc of secretsSnap.docs) {
          secretMap.set(sDoc.id, String(sDoc.data().inviteCode ?? ''));
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, `groups/${groupId}/inviteSecrets`);
      }

      const list: GroupInvite[] = groupDocs.map((docSnap) => {
        const d = docSnap.data();
        return {
          inviteId: String(d.inviteId ?? docSnap.id),
          groupId: String(d.groupId ?? groupId),
          groupName: String(d.groupName ?? ''),
          groupOwnerId: String(d.groupOwnerId ?? ''),
          email: String(d.email ?? ''),
          label: String(d.label ?? ''),
          status: d.status === 'accepted' ? 'accepted' : d.status === 'revoked' ? 'revoked' : 'pending',
          invitedByUid: String(d.invitedByUid ?? ''),
          invitedByEmail: String(d.invitedByEmail ?? ''),
          inviteCode: secretMap.get(docSnap.id),
          createdAtMs: tsToMs(d.createdAt),
          expiresAtMs: tsToMs(d.expiresAt),
          acceptedAtMs: tsToMs(d.acceptedAt),
        };
      });
      list.sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeMyAllInvites(
  userEmail: string,
  onData: (invites: GroupInvite[]) => void,
): Unsubscribe {
  const emailLower = normalizeEmail(userEmail);
  const path = 'invites';
  const q = query(collection(db, 'invites'), where('email', '==', emailLower));
  return onSnapshot(
    q,
    (snap) => {
      const list: GroupInvite[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          inviteId: String(d.inviteId ?? docSnap.id),
          groupId: String(d.groupId ?? ''),
          groupName: String(d.groupName ?? ''),
          groupOwnerId: String(d.groupOwnerId ?? ''),
          email: String(d.email ?? ''),
          label: String(d.label ?? ''),
          status: (d.status === 'accepted' ? 'accepted' : d.status === 'revoked' ? 'revoked' : 'pending') as 'pending' | 'accepted' | 'revoked',
          invitedByUid: String(d.invitedByUid ?? ''),
          invitedByEmail: String(d.invitedByEmail ?? ''),
          createdAtMs: tsToMs(d.createdAt),
          expiresAtMs: tsToMs(d.expiresAt),
          acceptedAtMs: tsToMs(d.acceptedAt),
        };
      });
      list.sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export function subscribeMyPendingInvites(
  userEmail: string,
  onData: (invites: GroupInvite[]) => void,
): Unsubscribe {
  return subscribeMyAllInvites(userEmail, (list) => {
    const now = Date.now();
    onData(list.filter((inv) => inv.status === 'pending' && inv.expiresAtMs > now));
  });
}

export async function createGroupInFirestore(
  user: UserProfile,
  name: string,
  description: string,
): Promise<string> {
  const groupId = generateSafeId('grp');
  const trimmedName = name.trim().slice(0, BLUEPRINT_LIMITS.GROUP_NAME_MAX);
  const trimmedDesc = description.trim().slice(0, BLUEPRINT_LIMITS.GROUP_DESC_MAX);
  const emailLower = normalizeEmail(user.email);
  const displayName = (user.displayName || emailLower.split('@')[0] || '代表').slice(0, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);

  const batch = writeBatch(db);
  batch.set(doc(db, 'groups', groupId), {
    groupId,
    name: trimmedName,
    description: trimmedDesc,
    ownerId: user.uid,
    ownerEmail: emailLower,
    ownerName: displayName,
    subOwnerIds: [],
    memberCount: 1,
    totalSessions: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'groups', groupId, 'members', user.uid), {
    uid: user.uid,
    groupId,
    groupOwnerId: user.uid,
    email: emailLower,
    displayName,
    label: '代表・顧問',
    role: 'owner',
    inviteId: 'owner_bootstrap',
    photoURL: sanitizePhotoUrl(user.photoURL),
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'users', user.uid, 'memberships', groupId), {
    groupId,
    groupName: trimmedName,
    joinedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `groups/${groupId}`);
  }

  // Best-effort initial join QR token so new classes have a ready-to-share QR immediately
  try {
    const joinToken = generateSecurityToken(16);
    const expiresAtMs = Date.now() + 30 * 86400_000;
    await setDoc(doc(db, 'groupJoinTokens', joinToken), {
      joinToken,
      groupId,
      groupName: trimmedName,
      groupOwnerId: user.uid,
      enabled: true,
      allowedDomain: '',
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(expiresAtMs),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking; owner can issue one later inside MemberManagementPanel
  }

  return groupId;
}

export async function inviteMemberInFirestore(
  group: ClubGroup,
  owner: UserProfile,
  targetEmail: string,
  label: string,
): Promise<{ inviteId: string; inviteCode: string }> {
  const inviteId = generateSafeId('inv');
  const inviteCode = generateSecurityToken(6);
  const emailLower = normalizeEmail(targetEmail);
  const cleanLabel = label.trim().slice(0, BLUEPRINT_LIMITS.LABEL_MAX);
  const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 86400_000);

  const batch = writeBatch(db);
  batch.set(doc(db, 'invites', inviteId), {
    inviteId,
    groupId: group.groupId,
    groupName: group.name,
    groupOwnerId: group.ownerId,
    email: emailLower,
    label: cleanLabel,
    status: 'pending',
    invitedByUid: owner.uid,
    invitedByEmail: normalizeEmail(owner.email),
    createdAt: serverTimestamp(),
    expiresAt,
  });
  batch.set(doc(db, 'groups', group.groupId, 'inviteSecrets', inviteId), {
    inviteId,
    groupId: group.groupId,
    groupOwnerId: group.ownerId,
    email: emailLower,
    inviteCode,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return { inviteId, inviteCode };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `invites/${inviteId}`);
  }
}

export async function acceptInviteInFirestore(
  user: UserProfile,
  invite: GroupInvite,
  verificationCode: string,
): Promise<{ alreadyMember: boolean; group: ClubGroup | null }> {
  const cleanCode = verificationCode.trim().toUpperCase();
  const emailLower = normalizeEmail(user.email);
  const displayName = (user.displayName?.trim() || emailLower.split('@')[0] || 'メンバー').slice(
    0,
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
  );

  // Check if user is already a member
  const memberRef = doc(db, 'groups', invite.groupId, 'members', user.uid);
  let existingMember;
  try {
    existingMember = await getDoc(memberRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `groups/${invite.groupId}/members/${user.uid}`);
  }
  if (existingMember.exists()) {
    await ensureMembershipIndexInFirestore(user.uid, invite.groupId, invite.groupName);
    const group = await fetchGroupByIdSafe(invite.groupId);
    return { alreadyMember: true, group };
  }

  const batch = writeBatch(db);
  batch.update(doc(db, 'invites', invite.inviteId), {
    status: 'accepted',
    submittedCode: cleanCode,
    acceptedByUid: user.uid,
    acceptedAt: serverTimestamp(),
  });
  batch.set(memberRef, {
    uid: user.uid,
    groupId: invite.groupId,
    groupOwnerId: invite.groupOwnerId,
    email: emailLower,
    displayName,
    label: invite.label || '',
    role: 'member',
    inviteId: invite.inviteId,
    photoURL: sanitizePhotoUrl(user.photoURL),
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'groups', invite.groupId), {
    memberCount: increment(1),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'users', user.uid, 'memberships', invite.groupId), {
    groupId: invite.groupId,
    groupName: invite.groupName,
    joinedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    const group = await fetchGroupByIdSafe(invite.groupId);
    return { alreadyMember: false, group };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invites/${invite.inviteId}`);
  }
}

export async function revokeInviteInFirestore(inviteId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'invites', inviteId), { status: 'revoked' });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invites/${inviteId}`);
  }
}

export async function removeMemberInFirestore(groupId: string, targetUid: string): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'groups', groupId, 'members', targetUid));
  batch.update(doc(db, 'groups', groupId), {
    memberCount: increment(-1),
    subOwnerIds: arrayRemove(targetUid),
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `groups/${groupId}/members/${targetUid}`);
  }
}

export async function removeMembershipIndexInFirestore(uid: string, groupId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'memberships', groupId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/memberships/${groupId}`);
  }
}

export async function transferOwnershipInFirestore(
  group: ClubGroup,
  currentOwnerUid: string,
  newOwner: GroupMember,
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, 'groups', group.groupId), {
    ownerId: newOwner.uid,
    ownerEmail: normalizeEmail(newOwner.email),
    ownerName: newOwner.displayName,
    subOwnerIds: (group.subOwnerIds ?? []).filter(
      (id) => id !== newOwner.uid && id !== currentOwnerUid,
    ),
    updatedAt: serverTimestamp(),
  });

  // Fetch all subcollection docs owned by currentOwnerUid to keep groupOwnerId synchronized
  const [membersSnap, sessionsSnap, attendanceSnap, invitesSnap, secretsSnap, joinTokensSnap] = await Promise.all([
    getDocs(query(collection(db, 'groups', group.groupId, 'members'), where('groupOwnerId', '==', currentOwnerUid))),
    getDocs(query(collection(db, 'groups', group.groupId, 'sessions'), where('groupOwnerId', '==', currentOwnerUid))),
    getDocs(query(collection(db, 'groups', group.groupId, 'attendance'), where('groupOwnerId', '==', currentOwnerUid))),
    getDocs(query(collection(db, 'invites'), where('groupOwnerId', '==', currentOwnerUid))),
    getDocs(query(collection(db, 'groups', group.groupId, 'inviteSecrets'), where('groupOwnerId', '==', currentOwnerUid))),
    getDocs(query(collection(db, 'groupJoinTokens'), where('groupOwnerId', '==', currentOwnerUid))),
  ]);

  let ops = 1;
  const maxBatchOps = 450;

  for (const d of membersSnap.docs) {
    if (ops >= maxBatchOps) break;
    const role = d.id === newOwner.uid ? 'owner' : d.id === currentOwnerUid ? 'member' : d.data().role;
    batch.update(d.ref, { role, groupOwnerId: newOwner.uid, updatedAt: serverTimestamp() });
    ops += 1;
  }
  for (const d of sessionsSnap.docs) {
    if (ops >= maxBatchOps) break;
    batch.update(d.ref, { groupOwnerId: newOwner.uid, updatedAt: serverTimestamp() });
    ops += 1;
  }
  for (const d of attendanceSnap.docs) {
    if (ops >= maxBatchOps) break;
    batch.update(d.ref, { groupOwnerId: newOwner.uid, updatedAt: serverTimestamp() });
    ops += 1;
  }
  for (const d of invitesSnap.docs) {
    if (ops >= maxBatchOps) break;
    if (String(d.data().groupId ?? '') !== group.groupId) continue;
    batch.update(d.ref, { groupOwnerId: newOwner.uid });
    ops += 1;
  }
  for (const d of secretsSnap.docs) {
    if (ops >= maxBatchOps) break;
    batch.update(d.ref, { groupOwnerId: newOwner.uid });
    ops += 1;
  }
  for (const d of joinTokensSnap.docs) {
    if (ops >= maxBatchOps) break;
    if (String(d.data().groupId ?? '') !== group.groupId) continue;
    batch.update(d.ref, { groupOwnerId: newOwner.uid, updatedAt: serverTimestamp() });
    ops += 1;
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `groups/${group.groupId}`);
  }
}

export async function setSubOwnerInFirestore(
  group: ClubGroup,
  targetUid: string,
  makeSubOwner: boolean,
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, 'groups', group.groupId), {
    subOwnerIds: makeSubOwner ? arrayUnion(targetUid) : arrayRemove(targetUid),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'groups', group.groupId, 'members', targetUid), {
    role: makeSubOwner ? 'sub_owner' : 'member',
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `groups/${group.groupId}`);
  }
}

export async function startSessionInFirestore(
  group: ClubGroup,
  ownerUid: string,
  params: {
    title: string;
    rotationSeconds: number;
    lateAfterMinutes: number;
    lateAfterMs?: number;
    requireLocation: boolean;
    locationLat: number;
    locationLng: number;
    locationRadiusMeters: number;
  },
): Promise<string> {
  const sessionId = generateSafeId('sess');
  const activeToken = generateSecurityToken(8);
  const nowMs = Date.now();
  const expiresAt = Timestamp.fromMillis(nowMs + (params.rotationSeconds + 15) * 1000);
  const lateAfterMs =
    typeof params.lateAfterMs === 'number'
      ? Math.max(0, Math.floor(params.lateAfterMs))
      : params.lateAfterMinutes > 0
        ? nowMs + params.lateAfterMinutes * 60_000
        : 0;

  const batch = writeBatch(db);
  batch.set(doc(db, 'groups', group.groupId, 'sessions', sessionId), {
    sessionId,
    groupId: group.groupId,
    groupOwnerId: ownerUid,
    title: params.title.trim().slice(0, BLUEPRINT_LIMITS.SESSION_TITLE_MAX),
    dateKey: formatDateKey(new Date(nowMs)),
    status: 'active',
    activeToken,
    previousToken: '',
    tokenExpiresAt: expiresAt,
    rotationSeconds: params.rotationSeconds,
    lateAfterMs,
    requireLocation: params.requireLocation,
    locationLat: params.locationLat,
    locationLng: params.locationLng,
    locationRadiusMeters: params.locationRadiusMeters,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'groups', group.groupId), {
    totalSessions: increment(1),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return sessionId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `groups/${group.groupId}/sessions/${sessionId}`);
  }
}

export async function updateActiveSessionSettingsInFirestore(
  groupId: string,
  ownerUid: string,
  params: {
    lateAfterMs: number;
    title?: string;
  },
): Promise<boolean> {
  const path = `groups/${groupId}/sessions`;
  try {
    const snap = await getDocs(
      query(collection(db, 'groups', groupId, 'sessions'), where('groupOwnerId', '==', ownerUid)),
    );
    const activeDoc = snap.docs.find((d) => d.data().status === 'active');
    if (!activeDoc) return false;

    const cleanLateMs = Math.max(0, Math.floor(params.lateAfterMs));
    const cleanTitle = params.title?.trim().slice(0, BLUEPRINT_LIMITS.SESSION_TITLE_MAX);
    const updatePayload: Record<string, unknown> = {
      lateAfterMs: cleanLateMs,
      updatedAt: serverTimestamp(),
    };
    if (cleanTitle) {
      updatePayload.title = cleanTitle;
    }
    await updateDoc(activeDoc.ref, updatePayload);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function rotateSessionTokenInFirestore(
  groupId: string,
  session: AttendanceSession,
): Promise<void> {
  const nextToken = generateSecurityToken(8);
  const expiresAt = Timestamp.fromMillis(Date.now() + (session.rotationSeconds + 15) * 1000);
  try {
    await updateDoc(doc(db, 'groups', groupId, 'sessions', session.sessionId), {
      previousToken: session.activeToken,
      activeToken: nextToken,
      tokenExpiresAt: expiresAt,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `groups/${groupId}/sessions/${session.sessionId}`);
  }
}

export async function closeSessionInFirestore(groupId: string, sessionId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'groups', groupId, 'sessions', sessionId), {
      status: 'closed',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `groups/${groupId}/sessions/${sessionId}`);
  }
}

export async function createManualAttendanceSessionInFirestore(
  group: ClubGroup,
  ownerUid: string,
  title: string,
): Promise<AttendanceSession> {
  const sessionId = generateSafeId('sess');
  const activeToken = generateSecurityToken(8);
  const nowMs = Date.now();
  const dateKey = formatDateKey(new Date(nowMs));
  const cleanTitle = title.trim().slice(0, BLUEPRINT_LIMITS.SESSION_TITLE_MAX) || `手動出席 (${dateKey})`;
  const expiresAtMs = nowMs + 60_000;

  const batch = writeBatch(db);
  batch.set(doc(db, 'groups', group.groupId, 'sessions', sessionId), {
    sessionId,
    groupId: group.groupId,
    groupOwnerId: ownerUid,
    title: cleanTitle,
    dateKey,
    status: 'closed',
    activeToken,
    previousToken: '',
    tokenExpiresAt: Timestamp.fromMillis(expiresAtMs),
    rotationSeconds: 30,
    lateAfterMs: 0,
    requireLocation: false,
    locationLat: 35.0,
    locationLng: 139.0,
    locationRadiusMeters: 150,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'groups', group.groupId), {
    totalSessions: increment(1),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return {
      sessionId,
      groupId: group.groupId,
      groupOwnerId: ownerUid,
      title: cleanTitle,
      dateKey,
      status: 'closed',
      activeToken,
      previousToken: '',
      tokenExpiresAtMs: expiresAtMs,
      rotationSeconds: 30,
      lateAfterMs: 0,
      requireLocation: false,
      locationLat: 35.0,
      locationLng: 139.0,
      locationRadiusMeters: 150,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `groups/${group.groupId}/sessions/${sessionId}`);
  }
}

export async function checkInWithQrInFirestore(
  user: UserProfile,
  payload: { groupId: string; sessionId: string; token: string },
  method: 'qr' | 'manual_code',
  note: string,
  coords?: { lat: number; lng: number } | null,
): Promise<{ status: 'present' | 'late'; sessionTitle: string }> {
  const sessRef = doc(db, 'groups', payload.groupId, 'sessions', payload.sessionId);
  let sessSnap;
  try {
    sessSnap = await getDocFromServer(sessRef);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
      const memberExists = await verifyMemberExistsOnServer(payload.groupId, user.uid);
      if (memberExists === false) {
        void removeMembershipIndexInFirestore(user.uid, payload.groupId).catch(() => {});
        throw new Error('このクラスのメンバー登録が確認できないため出席を記録できません。招待用QRコードからクラスに参加してください。');
      }
      if (memberExists === true) {
        try {
          sessSnap = await getDoc(sessRef);
        } catch (retryErr) {
          handleFirestoreError(retryErr, OperationType.GET, `groups/${payload.groupId}/sessions/${payload.sessionId}`);
        }
      } else {
        handleFirestoreError(err, OperationType.GET, `groups/${payload.groupId}/sessions/${payload.sessionId}`);
      }
    } else if (msg.includes('offline') || msg.includes('unavailable')) {
      try {
        sessSnap = await getDoc(sessRef);
      } catch (cacheErr) {
        handleFirestoreError(cacheErr, OperationType.GET, `groups/${payload.groupId}/sessions/${payload.sessionId}`);
      }
    } else {
      handleFirestoreError(err, OperationType.GET, `groups/${payload.groupId}/sessions/${payload.sessionId}`);
    }
  }

  if (!sessSnap.exists()) {
    throw new Error('出席セッションが見つからないか、このグループに参加していません。');
  }
  const s = sessSnap.data();
  if (s.status !== 'active') {
    throw new Error('この出席受付はすでに終了しています。');
  }
  const tokenUpper = payload.token.toUpperCase();
  if (tokenUpper !== s.activeToken && tokenUpper !== s.previousToken) {
    throw new Error('QRコードの有効期限が切れています。画面上の最新QRコードをスキャンしてください。');
  }
  const expiresMs = tsToMs(s.tokenExpiresAt);
  if (Date.now() > expiresMs) {
    throw new Error('QRコードの有効期限が切れました。最新のQRコードを読み取ってください。');
  }

  if (s.requireLocation) {
    if (!coords) {
      throw new Error('この活動は位置情報の確認が必要です。ブラウザの位置情報アクセスを許可してください。');
    }
    const dist = calculateDistanceMeters(coords.lat, coords.lng, Number(s.locationLat), Number(s.locationLng));
    if (dist > Number(s.locationRadiusMeters)) {
      throw new Error(`活動場所から離れています（現在距離 約${dist}m / 許可範囲 ${s.locationRadiusMeters}m以内）。`);
    }
  }

  const attendanceId = `${payload.sessionId}_${user.uid}`;
  const attRef = doc(db, 'groups', payload.groupId, 'attendance', attendanceId);
  let existingAtt;
  try {
    existingAtt = await getDocFromServer(attRef);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('offline') || msg.includes('unavailable')) {
      try {
        existingAtt = await getDoc(attRef);
      } catch (cacheErr) {
        handleFirestoreError(cacheErr, OperationType.GET, `groups/${payload.groupId}/attendance/${attendanceId}`);
      }
    } else {
      handleFirestoreError(err, OperationType.GET, `groups/${payload.groupId}/attendance/${attendanceId}`);
    }
  }
  if (existingAtt.exists()) {
    throw new Error('この活動の出席はすでに記録済みです。');
  }

  const group = await fetchGroupByIdSafe(payload.groupId);
  const authoritativeOwnerId = group?.ownerId || String(s.groupOwnerId);
  const status = resolveAttendanceStatus(Date.now(), Number(s.lateAfterMs ?? 0));
  const emailLower = normalizeEmail(user.email);
  const displayName = (user.displayName?.trim() || emailLower.split('@')[0] || 'メンバー').slice(0, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);

  try {
    await setDoc(attRef, {
      attendanceId,
      groupId: payload.groupId,
      groupOwnerId: authoritativeOwnerId,
      sessionId: payload.sessionId,
      sessionTitle: String(s.title),
      dateKey: String(s.dateKey),
      uid: user.uid,
      memberName: displayName,
      memberEmail: emailLower,
      status,
      method,
      scannedToken: tokenUpper,
      note: note.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX),
      scannedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { status, sessionTitle: String(s.title) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
      const memberExists = await verifyMemberExistsOnServer(payload.groupId, user.uid);
      if (memberExists === false) {
        void removeMembershipIndexInFirestore(user.uid, payload.groupId).catch(() => {});
        throw new Error('このクラスのメンバー登録が確認できません。招待用QRコードから再参加してください。');
      }
      try {
        const [latestAtt, latestSess] = await Promise.all([
          getDocFromServer(attRef).catch(() => null),
          getDocFromServer(sessRef).catch(() => null),
        ]);
        if (latestAtt?.exists()) {
          throw new Error('この活動の出席はすでに記録済みです。');
        }
        if (latestSess?.exists()) {
          const ls = latestSess.data();
          if (ls.status !== 'active') {
            throw new Error('この出席受付は終了しています。');
          }
          if (tokenUpper !== ls.activeToken && tokenUpper !== ls.previousToken) {
            throw new Error('QRコードが更新されました。画面上の最新QRコードをもう一度読み取ってください。');
          }
        }
      } catch (diagnosticErr) {
        if (diagnosticErr instanceof Error && !diagnosticErr.message.includes('permission')) {
          throw diagnosticErr;
        }
      }
    }
    handleFirestoreError(err, OperationType.CREATE, `groups/${payload.groupId}/attendance/${attendanceId}`);
  }
}

export async function upsertAttendanceByOwnerInFirestore(
  groupId: string,
  ownerUid: string,
  session: AttendanceSession,
  member: GroupMember,
  status: AttendanceStatus,
  note: string,
): Promise<void> {
  const attendanceId = `${session.sessionId}_${member.uid}`;
  const ref = doc(db, 'groups', groupId, 'attendance', attendanceId);
  const snap = await getDoc(ref);
  try {
    if (snap.exists()) {
      await updateDoc(ref, {
        status,
        note: note.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX),
        method: 'owner_edit',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        attendanceId,
        groupId,
        groupOwnerId: ownerUid,
        sessionId: session.sessionId,
        sessionTitle: session.title,
        dateKey: session.dateKey,
        uid: member.uid,
        memberName: member.displayName,
        memberEmail: normalizeEmail(member.email),
        status,
        method: 'owner_edit',
        scannedToken: '',
        note: note.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX),
        scannedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `groups/${groupId}/attendance/${attendanceId}`);
  }
}

export async function deleteAttendanceByOwnerInFirestore(
  groupId: string,
  sessionId: string,
  memberUid: string,
): Promise<void> {
  const attendanceId = `${sessionId}_${memberUid}`;
  try {
    await deleteDoc(doc(db, 'groups', groupId, 'attendance', attendanceId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `groups/${groupId}/attendance/${attendanceId}`);
  }
}

export function subscribeGroupJoinTokenAsOwner(
  groupId: string,
  ownerUid: string,
  onData: (token: GroupJoinToken | null) => void,
): Unsubscribe {
  const path = 'groupJoinTokens';
  const q = query(
    collection(db, 'groupJoinTokens'),
    where('groupOwnerId', '==', ownerUid),
  );
  return onSnapshot(
    q,
    (snap) => {
      const matchingDocs = snap.docs.filter((docSnap) => String(docSnap.data().groupId ?? '') === groupId);
      if (matchingDocs.length === 0) {
        onData(null);
        return;
      }
      const list: GroupJoinToken[] = matchingDocs.map((docSnap) => {
        const d = docSnap.data();
        return {
          joinToken: String(d.joinToken ?? docSnap.id),
          groupId: String(d.groupId ?? groupId),
          groupName: String(d.groupName ?? ''),
          groupOwnerId: String(d.groupOwnerId ?? ''),
          enabled: Boolean(d.enabled),
          allowedDomain: String(d.allowedDomain ?? ''),
          createdAtMs: tsToMs(d.createdAt),
          expiresAtMs: tsToMs(d.expiresAt),
          updatedAtMs: tsToMs(d.updatedAt),
        };
      });
      list.sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(list[0] ?? null);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path),
  );
}

export async function createOrRotateGroupJoinTokenInFirestore(
  group: ClubGroup,
  ownerUid: string,
  allowedDomainInput: string,
  ttlDays = 30,
): Promise<GroupJoinToken> {
  const cleanDomain = normalizeAllowedDomain(allowedDomainInput);
  const joinToken = generateSecurityToken(16);
  const nowMs = Date.now();
  const expiresAtMs = nowMs + ttlDays * 86400_000;

  const existingSnap = await getDocs(
    query(
      collection(db, 'groupJoinTokens'),
      where('groupOwnerId', '==', ownerUid),
    ),
  );

  const batch = writeBatch(db);
  for (const d of existingSnap.docs) {
    if (String(d.data().groupId ?? '') === group.groupId) {
      batch.delete(d.ref);
    }
  }
  batch.set(doc(db, 'groupJoinTokens', joinToken), {
    joinToken,
    groupId: group.groupId,
    groupName: group.name,
    groupOwnerId: ownerUid,
    enabled: true,
    allowedDomain: cleanDomain,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(expiresAtMs),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return {
      joinToken,
      groupId: group.groupId,
      groupName: group.name,
      groupOwnerId: ownerUid,
      enabled: true,
      allowedDomain: cleanDomain,
      createdAtMs: nowMs,
      expiresAtMs,
      updatedAtMs: nowMs,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `groupJoinTokens/${joinToken}`);
  }
}

export async function updateGroupJoinTokenInFirestore(
  joinToken: string,
  enabled: boolean,
  allowedDomainInput: string,
): Promise<void> {
  const cleanDomain = normalizeAllowedDomain(allowedDomainInput);
  try {
    await updateDoc(doc(db, 'groupJoinTokens', joinToken), {
      enabled,
      allowedDomain: cleanDomain,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `groupJoinTokens/${joinToken}`);
  }
}

export async function fetchGroupJoinTokenInfo(joinToken: string): Promise<GroupJoinToken | null> {
  const cleanToken = joinToken.trim().toUpperCase();
  if (!/^[A-Z0-9]{12,32}$/.test(cleanToken)) return null;
  try {
    const snap = await getDoc(doc(db, 'groupJoinTokens', cleanToken));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      joinToken: String(d.joinToken ?? snap.id),
      groupId: String(d.groupId ?? ''),
      groupName: String(d.groupName ?? ''),
      groupOwnerId: String(d.groupOwnerId ?? ''),
      enabled: Boolean(d.enabled),
      allowedDomain: String(d.allowedDomain ?? ''),
      createdAtMs: tsToMs(d.createdAt),
      expiresAtMs: tsToMs(d.expiresAt),
      updatedAtMs: tsToMs(d.updatedAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `groupJoinTokens/${cleanToken}`);
  }
}

export async function joinGroupWithTokenInFirestore(
  user: UserProfile,
  joinToken: string,
): Promise<{ groupId: string; groupName: string; alreadyMember: boolean; group: ClubGroup | null }> {
  const info = await fetchGroupJoinTokenInfo(joinToken);
  if (!info) {
    throw new Error('招待用QRコードが見つからないか、無効化されています。');
  }
  if (!info.enabled) {
    throw new Error('この招待用QRコードは管理者により一時停止されています。');
  }
  if (Date.now() > info.expiresAtMs) {
    throw new Error('この招待用QRコードの有効期限が切れています。管理者に再発行を依頼してください。');
  }
  const emailLower = normalizeEmail(user.email);
  if (info.allowedDomain) {
    const domain = emailLower.split('@')[1] ?? '';
    if (domain !== info.allowedDomain) {
      throw new Error(`この招待QRは @${info.allowedDomain} のGoogleアカウント限定です。`);
    }
  }

  const memberRef = doc(db, 'groups', info.groupId, 'members', user.uid);
  let existingMember;
  try {
    existingMember = await getDoc(memberRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `groups/${info.groupId}/members/${user.uid}`);
  }
  if (existingMember.exists()) {
    await ensureMembershipIndexInFirestore(user.uid, info.groupId, info.groupName);
    const group = await fetchGroupByIdSafe(info.groupId);
    return { groupId: info.groupId, groupName: info.groupName, alreadyMember: true, group };
  }

  const displayName = (user.displayName?.trim() || emailLower.split('@')[0] || 'メンバー').slice(
    0,
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
  );

  const batch = writeBatch(db);
  batch.set(memberRef, {
    uid: user.uid,
    groupId: info.groupId,
    groupOwnerId: info.groupOwnerId,
    email: emailLower,
    displayName,
    label: '',
    role: 'member',
    inviteId: info.joinToken,
    photoURL: sanitizePhotoUrl(user.photoURL),
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'groups', info.groupId), {
    memberCount: increment(1),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'users', user.uid, 'memberships', info.groupId), {
    groupId: info.groupId,
    groupName: info.groupName,
    joinedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    const group = await fetchGroupByIdSafe(info.groupId);
    return { groupId: info.groupId, groupName: info.groupName, alreadyMember: false, group };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `groups/${info.groupId}/members/${user.uid}`);
  }
}

export async function fetchInviteByIdInFirestore(inviteId: string): Promise<GroupInvite | null> {
  try {
    const snap = await getDoc(doc(db, 'invites', inviteId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      inviteId: String(d.inviteId ?? snap.id),
      groupId: String(d.groupId ?? ''),
      groupName: String(d.groupName ?? ''),
      groupOwnerId: String(d.groupOwnerId ?? ''),
      email: String(d.email ?? ''),
      label: String(d.label ?? ''),
      status: d.status === 'accepted' ? 'accepted' : d.status === 'revoked' ? 'revoked' : 'pending',
      invitedByUid: String(d.invitedByUid ?? ''),
      invitedByEmail: String(d.invitedByEmail ?? ''),
      createdAtMs: tsToMs(d.createdAt),
      expiresAtMs: tsToMs(d.expiresAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `invites/${inviteId}`);
  }
}
