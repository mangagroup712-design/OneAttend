import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleProvider } from '../lib/firebase';
import {
  AttendanceRecord,
  AttendanceSession,
  AttendanceStatus,
  ClubGroup,
  EmailDeliveryResult,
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
  isValidEmailAddress,
  normalizeAllowedDomain,
  normalizeEmail,
  resolveAttendanceStatus,
} from '../utils/attendanceLogic';
import { createInitialDemoState, DEMO_PERSONAS, DemoState } from '../services/demoStore';
import {
  acceptInviteInFirestore,
  checkInWithQrInFirestore,
  closeSessionInFirestore,
  createGroupInFirestore,
  createManualAttendanceSessionInFirestore,
  createOrRotateGroupJoinTokenInFirestore,
  deleteAttendanceByOwnerInFirestore,
  ensureMembershipIndexInFirestore,
  fetchInviteByIdInFirestore,
  inviteMemberInFirestore,
  joinGroupWithTokenInFirestore,
  removeMemberInFirestore,
  removeMembershipIndexInFirestore,
  revokeInviteInFirestore,
  setSubOwnerInFirestore,
  rotateSessionTokenInFirestore,
  startSessionInFirestore,
  subscribeActiveSessionForGroup,
  subscribeAttendanceRecords,
  subscribeGroup,
  subscribeGroupInvitesAsOwner,
  subscribeGroupJoinTokenAsOwner,
  subscribeGroupMembersAsOwner,
  subscribeGroupSessionsAsOwner,
  subscribeMyAllInvites,
  subscribeMyMemberProfile,
  subscribeOwnedGroups,
  subscribeUserMemberships,
  syncMyMemberProfileInFirestore,
  transferOwnershipInFirestore,
  updateActiveSessionSettingsInFirestore,
  updateGroupJoinTokenInFirestore,
  upsertAttendanceByOwnerInFirestore,
  verifyMemberExistsOnServer,
} from '../services/firestoreService';

export interface StartSessionInput {
  title: string;
  rotationSeconds: number;
  lateAfterMinutes: number;
  lateAfterMs?: number;
  requireLocation: boolean;
  locationLat: number;
  locationLng: number;
  locationRadiusMeters: number;
}

export interface LaunchQrOptions {
  title?: string;
  lateAfterMs?: number;
}

interface ClubContextValue {
  authReady: boolean;
  isDemoMode: boolean;
  emailConfigured: boolean;
  demoPersonaId: string;
  user: UserProfile | null;
  memberships: UserMembershipIndex[];
  groups: ClubGroup[];
  groupsLoading: boolean;
  activeSessionByGroup: Record<string, boolean>;
  anyActiveDemoSession: AttendanceSession | null;
  activeGroupId: string | null;
  activeGroup: ClubGroup | null;
  myMemberProfile: GroupMember | null;
  isOwner: boolean;
  isSubOwner: boolean;
  canManage: boolean;
  isAnyOwner: boolean;
  isAnyManager: boolean;
  members: GroupMember[];
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
  groupInvites: GroupInvite[];
  groupJoinToken: GroupJoinToken | null;
  myPendingInvites: GroupInvite[];
  deepLinkInvite: { inviteId: string; code: string } | null;
  clearDeepLinkInvite: () => void;
  deepLinkJoinToken: string | null;
  clearDeepLinkJoinToken: () => void;
  setActiveGroupId: (groupId: string | null) => void;
  loginWithGoogle: () => Promise<void>;
  enterDemoMode: (personaId?: string) => void;
  switchDemoPersona: (personaId: string) => void;
  logout: () => Promise<void>;
  createGroup: (name: string, description: string) => Promise<string>;
  inviteMember: (
    email: string,
    label: string,
  ) => Promise<{ inviteId: string; inviteCode: string; emailDelivery: EmailDeliveryResult }>;
  resendInviteEmail: (invite: GroupInvite) => Promise<EmailDeliveryResult>;
  acceptInvite: (invite: GroupInvite, code: string) => Promise<void>;
  acceptInviteByIdAndCode: (
    inviteId: string,
    code: string,
  ) => Promise<{ groupId: string; groupName: string; alreadyMember?: boolean }>;
  revokeInvite: (inviteId: string) => Promise<void>;
  createOrRotateGroupJoinToken: (allowedDomain: string) => Promise<GroupJoinToken>;
  toggleGroupJoinToken: (enabled: boolean, allowedDomain: string) => Promise<void>;
  joinGroupWithToken: (
    joinToken: string,
  ) => Promise<{ groupId: string; groupName: string; alreadyMember?: boolean }>;
  removeMember: (targetUid: string) => Promise<void>;
  transferOwnership: (newOwnerUid: string) => Promise<void>;
  addSubOwner: (targetUid: string) => Promise<void>;
  removeSubOwner: (targetUid: string) => Promise<void>;
  startSession: (input: StartSessionInput) => Promise<string>;
  launchOneTapQr: (groupId: string, options?: LaunchQrOptions) => Promise<void>;
  rotateSessionToken: (session: AttendanceSession) => Promise<void>;
  closeSession: (sessionId: string) => Promise<void>;
  checkInWithQr: (
    payload: { groupId: string; sessionId: string; token: string },
    method: 'qr' | 'manual_code',
    note: string,
    coords?: { lat: number; lng: number } | null,
  ) => Promise<{ status: 'present' | 'late'; sessionTitle: string }>;
  upsertAttendance: (
    session: AttendanceSession,
    member: GroupMember,
    status: AttendanceStatus,
    note: string,
  ) => Promise<void>;
  markMemberPresent: (member: GroupMember, targetSessionId?: string) => Promise<string>;
  cancelMemberAttendance: (sessionId: string, memberUid: string) => Promise<void>;
}

const ClubContext = createContext<ClubContextValue | null>(null);

export function useClub(): ClubContextValue {
  const ctx = useContext(ClubContext);
  if (!ctx) throw new Error('useClub must be used inside ClubProvider');
  return ctx;
}

export function ClubProvider({ children }: { children: React.ReactNode }) {
  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return { autostart: false, inviteId: '', code: '', joinToken: '' };
    }
    const sp = new URLSearchParams(window.location.search);
    return {
      autostart: sp.get('autostart') === '1',
      inviteId: (sp.get('invite') ?? sp.get('i') ?? '').trim(),
      code: (sp.get('code') ?? sp.get('c') ?? '').trim().toUpperCase(),
      joinToken: (sp.get('joinToken') ?? sp.get('jt') ?? '').trim().toUpperCase(),
    };
  }, []);

  const [isDemoMode, setIsDemoMode] = useState<boolean>(initialParams.autostart);
  const [demoState, setDemoState] = useState<DemoState>(() => createInitialDemoState());
  const [serverEmailConfigured, setServerEmailConfigured] = useState<boolean>(false);
  const [deepLinkInvite, setDeepLinkInvite] = useState<{ inviteId: string; code: string } | null>(() =>
    initialParams.inviteId ? { inviteId: initialParams.inviteId, code: initialParams.code } : null,
  );
  const [deepLinkJoinToken, setDeepLinkJoinToken] = useState<string | null>(() =>
    initialParams.joinToken ? initialParams.joinToken : null,
  );

  // Firebase Auth state
  const [authReady, setAuthReady] = useState<boolean>(initialParams.autostart);
  const [firebaseUser, setFirebaseUser] = useState<UserProfile | null>(null);

  // Firestore synced state
  const [fbMemberships, setFbMemberships] = useState<UserMembershipIndex[]>([]);
  const [fbMembershipsLoaded, setFbMembershipsLoaded] = useState<boolean>(false);
  const [fbOwnedGroups, setFbOwnedGroups] = useState<ClubGroup[]>([]);
  const [fbOwnedGroupsLoaded, setFbOwnedGroupsLoaded] = useState<boolean>(false);
  const [fbGroupsMap, setFbGroupsMap] = useState<Record<string, ClubGroup>>({});
  const [fbResolvedGroupIds, setFbResolvedGroupIds] = useState<Record<string, boolean>>({});
  const [fbActiveSessionByGroup, setFbActiveSessionByGroup] = useState<Record<string, boolean>>({});
  const [fbActiveGroupId, setFbActiveGroupId] = useState<string | null>(null);
  const [fbActiveGroup, setFbActiveGroup] = useState<ClubGroup | null>(null);
  const [fbMyMember, setFbMyMember] = useState<GroupMember | null>(null);
  const [fbMembers, setFbMembers] = useState<GroupMember[]>([]);
  const [fbSessions, setFbSessions] = useState<AttendanceSession[]>([]);
  const [fbRecords, setFbRecords] = useState<AttendanceRecord[]>([]);
  const [fbGroupInvites, setFbGroupInvites] = useState<GroupInvite[]>([]);
  const [fbGroupJoinToken, setFbGroupJoinToken] = useState<GroupJoinToken | null>(null);
  const [fbAllInvites, setFbAllInvites] = useState<GroupInvite[]>([]);

  const [demoActiveGroupId, setDemoActiveGroupId] = useState<string | null>(
    () => createInitialDemoState().groups[0]?.groupId ?? null,
  );

  // Check server email configuration status on mount
  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { emailConfigured?: boolean } | null) => {
        if (!cancelled && data && typeof data.emailConfigured === 'boolean') {
          setServerEmailConfigured(data.emailConfigured);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      if (u && u.email) {
        setFirebaseUser({
          uid: u.uid,
          email: normalizeEmail(u.email),
          displayName: u.displayName || normalizeEmail(u.email).split('@')[0] || 'ユーザー',
          photoURL: u.photoURL || undefined,
          emailVerified: u.emailVerified,
        });
      } else {
        setFirebaseUser(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const fbUid = firebaseUser?.uid ?? null;
  const fbEmail = firebaseUser?.email ?? null;

  // Subscribe to user's memberships, owned groups, and email invites in Firebase mode
  useEffect(() => {
    if (isDemoMode || !authReady || !fbUid || !fbEmail) {
      setFbMemberships([]);
      setFbMembershipsLoaded(false);
      setFbOwnedGroups([]);
      setFbOwnedGroupsLoaded(false);
      setFbGroupsMap({});
      setFbResolvedGroupIds({});
      setFbActiveSessionByGroup({});
      setFbActiveGroupId(null);
      setFbAllInvites([]);
      return;
    }

    setFbMembershipsLoaded(false);
    setFbOwnedGroupsLoaded(false);

    const unsubMemberships = subscribeUserMemberships(fbUid, (list) => {
      setFbMemberships(list);
      setFbMembershipsLoaded(true);
      setFbActiveGroupId((prev) => {
        if (prev && list.some((m) => m.groupId === prev)) return prev;
        return list[0]?.groupId ?? prev ?? null;
      });
    });

    const unsubOwnedGroups = subscribeOwnedGroups(fbUid, (owned) => {
      setFbOwnedGroups(owned);
      setFbOwnedGroupsLoaded(true);
      setFbGroupsMap((prev) => {
        const next = { ...prev };
        for (const g of owned) {
          next[g.groupId] = g;
        }
        return next;
      });
      if (owned.length > 0) {
        setFbActiveGroupId((prev) => prev ?? owned[0].groupId);
      }
    });

    const unsubInvites = subscribeMyAllInvites(fbEmail, setFbAllInvites);
    return () => {
      unsubMemberships();
      unsubOwnedGroups();
      unsubInvites();
    };
  }, [isDemoMode, authReady, fbUid, fbEmail]);

  // Self-heal missing membership index records for owned groups & accepted email invites
  useEffect(() => {
    if (isDemoMode || !authReady || !fbUid || !fbMembershipsLoaded || !fbOwnedGroupsLoaded) return;
    const knownIds = new Set(fbMemberships.map((m) => m.groupId));

    for (const og of fbOwnedGroups) {
      if (!knownIds.has(og.groupId)) {
        void ensureMembershipIndexInFirestore(fbUid, og.groupId, og.name);
      }
    }

    for (const inv of fbAllInvites) {
      if (inv.status === 'accepted' && !knownIds.has(inv.groupId)) {
        void (async () => {
          const exists = await verifyMemberExistsOnServer(inv.groupId, fbUid);
          if (exists === true) {
            await ensureMembershipIndexInFirestore(fbUid, inv.groupId, inv.groupName);
          }
        })();
      }
    }
  }, [
    isDemoMode,
    authReady,
    fbUid,
    fbMembershipsLoaded,
    fbOwnedGroupsLoaded,
    fbMemberships,
    fbOwnedGroups,
    fbAllInvites,
  ]);

  const fbMembershipIdsKey = useMemo(
    () =>
      fbMemberships
        .map((m) => m.groupId)
        .filter(Boolean)
        .sort()
        .join(','),
    [fbMemberships],
  );

  // Subscribe to all joined groups metadata for Home class tiles with non-destructive verification
  useEffect(() => {
    if (isDemoMode || !authReady || !fbUid || !fbMembershipIdsKey) {
      return;
    }
    let disposed = false;
    const ids = fbMembershipIdsKey.split(',').filter(Boolean);
    const activeUnsubs = new Map<string, () => void>();
    const retryTimers: number[] = [];

    const attachGroupListener = (groupId: string, attempt = 0) => {
      if (disposed) return;
      const prevUnsub = activeUnsubs.get(groupId);
      if (prevUnsub) prevUnsub();

      const unsub = subscribeGroup(
        groupId,
        (g) => {
          if (disposed) return;
          setFbResolvedGroupIds((prev) => ({ ...prev, [groupId]: true }));
          setFbGroupsMap((prev) => {
            if (!g) {
              const copy = { ...prev };
              delete copy[groupId];
              return copy;
            }
            return { ...prev, [groupId]: g };
          });
        },
        () => {
          if (disposed) return;
          // NEVER delete membership index blindly — confirm on server first
          void (async () => {
            const exists = await verifyMemberExistsOnServer(groupId, fbUid);
            if (disposed) return;
            if (exists === false) {
              setFbResolvedGroupIds((prev) => ({ ...prev, [groupId]: true }));
              setFbGroupsMap((prev) => {
                const copy = { ...prev };
                delete copy[groupId];
                return copy;
              });
              void removeMembershipIndexInFirestore(fbUid, groupId).catch(() => {});
            } else if (exists === true && attempt < 3) {
              const timerId = window.setTimeout(() => {
                attachGroupListener(groupId, attempt + 1);
              }, 1000 * (attempt + 1));
              retryTimers.push(timerId);
            } else {
              setFbResolvedGroupIds((prev) => ({ ...prev, [groupId]: true }));
            }
          })();
        },
      );
      activeUnsubs.set(groupId, unsub);
    };

    for (const gid of ids) {
      attachGroupListener(gid, 0);
    }

    return () => {
      disposed = true;
      for (const timerId of retryTimers) window.clearTimeout(timerId);
      for (const u of activeUnsubs.values()) u();
    };
  }, [isDemoMode, authReady, fbUid, fbMembershipIdsKey]);

  const fbMyPendingInvites = useMemo(() => {
    const now = Date.now();
    return fbAllInvites.filter((inv) => inv.status === 'pending' && inv.expiresAtMs > now);
  }, [fbAllInvites]);

  // Subscribe to active session status for all manageable groups
  // (owned groups + groups where the user is a sub-owner).
  const fbManageableGroupOwners = useMemo(() => {
    const map = new Map<string, string>();
    if (!fbUid) return map;
    for (const g of fbOwnedGroups) map.set(g.groupId, g.ownerId);
    for (const g of Object.values(fbGroupsMap)) {
      if (g.ownerId === fbUid || (g.subOwnerIds ?? []).includes(fbUid)) {
        map.set(g.groupId, g.ownerId);
      }
    }
    return map;
  }, [fbOwnedGroups, fbGroupsMap, fbUid]);
  const fbManageableGroupIdsKey = useMemo(
    () => Array.from(fbManageableGroupOwners.keys()).sort().join(','),
    [fbManageableGroupOwners],
  );

  const fbManageableGroupOwnersRef = useRef(fbManageableGroupOwners);
  fbManageableGroupOwnersRef.current = fbManageableGroupOwners;
  useEffect(() => {
    if (isDemoMode || !authReady || !fbUid || !fbManageableGroupIdsKey) {
      setFbActiveSessionByGroup({});
      return;
    }
    const ids = fbManageableGroupIdsKey.split(',').filter(Boolean);
    const unsubs = ids.map((gid) =>
      subscribeActiveSessionForGroup(
        gid,
        fbManageableGroupOwnersRef.current.get(gid) ?? fbUid,
        (hasActive) => {
          setFbActiveSessionByGroup((prev) =>
            prev[gid] === hasActive ? prev : { ...prev, [gid]: hasActive },
          );
        },
      ),
    );
    return () => {
      for (const u of unsubs) u();
    };
    // Depend on the id key only: the owners Map identity changes whenever
    // any group doc updates, and resubscribing on every change could drop
    // the active-session state (terminal-started sessions looked inactive).
  }, [isDemoMode, authReady, fbUid, fbManageableGroupIdsKey]);

  // Subscribe to active group & member profile in Firebase mode
  useEffect(() => {
    setFbActiveGroup(null);
    setFbMyMember(null);
    if (isDemoMode || !authReady || !fbUid || !fbActiveGroupId) {
      return;
    }
    const unsubGroup = subscribeGroup(
      fbActiveGroupId,
      (g) => setFbActiveGroup(g),
      () => setFbActiveGroup(null),
    );
    const unsubMyMember = subscribeMyMemberProfile(fbActiveGroupId, fbUid, (m) => {
      setFbMyMember(m);
    });
    return () => {
      unsubGroup();
      unsubMyMember();
    };
  }, [isDemoMode, authReady, fbUid, fbActiveGroupId]);

  const resolvedFbActiveGroup = useMemo(() => {
    if (!fbActiveGroupId) return null;
    if (fbActiveGroup && fbActiveGroup.groupId === fbActiveGroupId) return fbActiveGroup;
    return (
      fbGroupsMap[fbActiveGroupId] ??
      fbOwnedGroups.find((g) => g.groupId === fbActiveGroupId) ??
      null
    );
  }, [fbActiveGroupId, fbActiveGroup, fbGroupsMap, fbOwnedGroups]);

  const fbIsOwner = Boolean(
    fbUid && resolvedFbActiveGroup && resolvedFbActiveGroup.ownerId === fbUid,
  );
  const fbIsSubOwner = Boolean(
    fbUid &&
      resolvedFbActiveGroup &&
      !fbIsOwner &&
      (resolvedFbActiveGroup.subOwnerIds ?? []).includes(fbUid),
  );
  const fbCanManage = fbIsOwner || fbIsSubOwner;

  const fbActiveMyMember =
    fbMyMember && fbActiveGroupId && fbMyMember.groupId === fbActiveGroupId ? fbMyMember : null;

  // Subscribe to group subcollections (Owner gets full lists; member gets own records)
  useEffect(() => {
    if (isDemoMode || !authReady || !fbUid || !fbActiveGroupId || (!fbActiveMyMember && !fbCanManage)) {
      setFbMembers([]);
      setFbSessions([]);
      setFbRecords([]);
      setFbGroupInvites([]);
      setFbGroupJoinToken(null);
      return;
    }
    const unsubs: (() => void)[] = [];
    const groupOwnerId = resolvedFbActiveGroup?.ownerId ?? fbUid;
    unsubs.push(
      subscribeAttendanceRecords(fbActiveGroupId, fbUid, fbCanManage, groupOwnerId, setFbRecords),
    );

    if (fbCanManage) {
      unsubs.push(subscribeGroupMembersAsOwner(fbActiveGroupId, groupOwnerId, setFbMembers));
      unsubs.push(subscribeGroupSessionsAsOwner(fbActiveGroupId, groupOwnerId, setFbSessions));
      unsubs.push(subscribeGroupInvitesAsOwner(fbActiveGroupId, groupOwnerId, setFbGroupInvites));
      unsubs.push(subscribeGroupJoinTokenAsOwner(fbActiveGroupId, groupOwnerId, setFbGroupJoinToken));
    } else if (fbActiveMyMember) {
      setFbMembers([fbActiveMyMember]);
      setFbSessions([]);
      setFbGroupInvites([]);
      setFbGroupJoinToken(null);
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [isDemoMode, authReady, fbUid, fbActiveGroupId, fbActiveMyMember, fbCanManage, resolvedFbActiveGroup]);

  // Keep signed-in member Google displayName & photoURL synced
  useEffect(() => {
    if (isDemoMode || !authReady || !firebaseUser || !fbActiveGroupId || !fbActiveMyMember) {
      return;
    }
    void syncMyMemberProfileInFirestore(fbActiveGroupId, firebaseUser, fbActiveMyMember);
  }, [isDemoMode, authReady, firebaseUser, fbActiveGroupId, fbActiveMyMember]);

  // Derived active persona / state
  const activeUser: UserProfile | null = useMemo(() => {
    if (!isDemoMode) return firebaseUser;
    const persona =
      DEMO_PERSONAS.find((p) => p.id === demoState.activePersonaId) ?? DEMO_PERSONAS[0];
    return persona.user;
  }, [isDemoMode, firebaseUser, demoState.activePersonaId]);

  const demoMemberships = useMemo<UserMembershipIndex[]>(() => {
    if (!isDemoMode || !activeUser) return [];
    const list: UserMembershipIndex[] = [];
    for (const g of demoState.groups) {
      const m = (demoState.membersByGroup[g.groupId] ?? []).find((x) => x.uid === activeUser.uid);
      if (m) {
        list.push({ groupId: g.groupId, groupName: g.name, joinedAtMs: m.joinedAtMs });
      }
    }
    return list;
  }, [isDemoMode, activeUser, demoState]);

  const groups = useMemo<ClubGroup[]>(() => {
    if (!isDemoMode) {
      const result: ClubGroup[] = [];
      const seen = new Set<string>();
      for (const m of fbMemberships) {
        const g = fbGroupsMap[m.groupId] ?? fbOwnedGroups.find((og) => og.groupId === m.groupId);
        if (g && !seen.has(g.groupId)) {
          seen.add(g.groupId);
          result.push(g);
        }
      }
      for (const og of fbOwnedGroups) {
        if (!seen.has(og.groupId)) {
          seen.add(og.groupId);
          result.push(og);
        }
      }
      return result;
    }
    if (!activeUser) return [];
    return demoState.groups.filter((g) =>
      (demoState.membersByGroup[g.groupId] ?? []).some((m) => m.uid === activeUser.uid),
    );
  }, [isDemoMode, fbMemberships, fbGroupsMap, fbOwnedGroups, demoState, activeUser]);

  const groupsLoading = useMemo(() => {
    if (isDemoMode || !fbUid) return false;
    if (!fbMembershipsLoaded || !fbOwnedGroupsLoaded) return true;
    return fbMemberships.some(
      (m) =>
        !fbGroupsMap[m.groupId] &&
        !fbOwnedGroups.some((og) => og.groupId === m.groupId) &&
        !fbResolvedGroupIds[m.groupId],
    );
  }, [
    isDemoMode,
    fbUid,
    fbMembershipsLoaded,
    fbOwnedGroupsLoaded,
    fbMemberships,
    fbGroupsMap,
    fbOwnedGroups,
    fbResolvedGroupIds,
  ]);

  const activeSessionByGroup = useMemo<Record<string, boolean>>(() => {
    if (!isDemoMode) {
      // Merge the active group's own session list as a second source, so a
      // session started from a terminal shows as receiving even if the
      // per-group subscription has not delivered yet.
      if (fbActiveGroupId && fbSessions.some((sess) => sess.status === 'active')) {
        return { ...fbActiveSessionByGroup, [fbActiveGroupId]: true };
      }
      return fbActiveSessionByGroup;
    }
    const map: Record<string, boolean> = {};
    for (const g of groups) {
      map[g.groupId] = (demoState.sessionsByGroup[g.groupId] ?? []).some(
        (s) => s.status === 'active',
      );
    }
    return map;
  }, [isDemoMode, fbActiveSessionByGroup, fbActiveGroupId, fbSessions, groups, demoState.sessionsByGroup]);

  const anyActiveDemoSession = useMemo<AttendanceSession | null>(() => {
    if (!isDemoMode) return null;
    for (const g of groups) {
      const found = (demoState.sessionsByGroup[g.groupId] ?? []).find(
        (s) => s.status === 'active',
      );
      if (found) return found;
    }
    return null;
  }, [isDemoMode, groups, demoState.sessionsByGroup]);

  const activeGroupId = isDemoMode ? demoActiveGroupId : fbActiveGroupId;

  const activeGroup = useMemo(() => {
    if (!isDemoMode) return resolvedFbActiveGroup;
    if (!demoActiveGroupId) return null;
    const g = demoState.groups.find((x) => x.groupId === demoActiveGroupId) ?? null;
    if (!g || !activeUser) return null;
    const isMember = (demoState.membersByGroup[g.groupId] ?? []).some((m) => m.uid === activeUser.uid);
    return isMember ? g : null;
  }, [isDemoMode, resolvedFbActiveGroup, demoActiveGroupId, demoState, activeUser]);

  const myMemberProfile = useMemo(() => {
    if (!isDemoMode) return fbMyMember;
    if (!activeGroup || !activeUser) return null;
    return (
      (demoState.membersByGroup[activeGroup.groupId] ?? []).find((m) => m.uid === activeUser.uid) ??
      null
    );
  }, [isDemoMode, fbMyMember, activeGroup, activeUser, demoState]);

  const isOwner = Boolean(activeUser && activeGroup && activeGroup.ownerId === activeUser.uid);
  const isSubOwner = Boolean(
    activeUser &&
      activeGroup &&
      !isOwner &&
      (activeGroup.subOwnerIds ?? []).includes(activeUser.uid),
  );
  const canManage = isOwner || isSubOwner;
  const isAnyOwner = Boolean(activeUser && groups.some((g) => g.ownerId === activeUser.uid));
  const isAnyManager = Boolean(
    activeUser &&
      groups.some(
        (g) => g.ownerId === activeUser.uid || (g.subOwnerIds ?? []).includes(activeUser.uid),
      ),
  );

  const members = useMemo(() => {
    if (!isDemoMode) return fbMembers;
    if (!activeGroup) return [];
    const all = demoState.membersByGroup[activeGroup.groupId] ?? [];
    if (canManage) return all;
    return myMemberProfile ? [myMemberProfile] : [];
  }, [isDemoMode, fbMembers, activeGroup, demoState, canManage, myMemberProfile]);

  const sessions = useMemo(() => {
    if (!isDemoMode) return fbSessions;
    if (!activeGroup) return [];
    return [...(demoState.sessionsByGroup[activeGroup.groupId] ?? [])].sort(
      (a, b) => b.createdAtMs - a.createdAtMs,
    );
  }, [isDemoMode, fbSessions, activeGroup, demoState]);

  const records = useMemo(() => {
    if (!isDemoMode) return fbRecords;
    if (!activeGroup || !activeUser) return [];
    const all = demoState.recordsByGroup[activeGroup.groupId] ?? [];
    const filtered = canManage ? all : all.filter((r) => r.uid === activeUser.uid);
    return [...filtered].sort((a, b) => b.scannedAtMs - a.scannedAtMs);
  }, [isDemoMode, fbRecords, activeGroup, activeUser, demoState, canManage]);

  const groupInvites = useMemo(() => {
    if (!isDemoMode) return fbGroupInvites;
    if (!activeGroup || !canManage) return [];
    return demoState.invites
      .filter((inv) => inv.groupId === activeGroup.groupId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [isDemoMode, fbGroupInvites, activeGroup, canManage, demoState]);

  const groupJoinToken = useMemo<GroupJoinToken | null>(() => {
    if (!isDemoMode) return fbGroupJoinToken;
    if (!activeGroup || !canManage) return null;
    return demoState.joinTokensByGroup[activeGroup.groupId] ?? null;
  }, [isDemoMode, fbGroupJoinToken, activeGroup, canManage, demoState.joinTokensByGroup]);

  const myPendingInvites = useMemo(() => {
    if (!isDemoMode) return fbMyPendingInvites;
    if (!activeUser) return [];
    const now = Date.now();
    const emailLower = normalizeEmail(activeUser.email);
    return demoState.invites.filter(
      (inv) => inv.status === 'pending' && inv.email === emailLower && inv.expiresAtMs > now,
    );
  }, [isDemoMode, fbMyPendingInvites, activeUser, demoState]);

  const setActiveGroupId = useCallback(
    (gid: string | null) => {
      if (isDemoMode) setDemoActiveGroupId(gid);
      else setFbActiveGroupId(gid);
    },
    [isDemoMode],
  );

  const clearDeepLinkInvite = useCallback(() => {
    setDeepLinkInvite(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      url.searchParams.delete('code');
      url.searchParams.delete('i');
      url.searchParams.delete('c');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const clearDeepLinkJoinToken = useCallback(() => {
    setDeepLinkJoinToken(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('joinToken');
      url.searchParams.delete('jt');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setIsDemoMode(false);
    await signInWithPopup(auth, googleProvider);
  }, []);

  const enterDemoMode = useCallback((personaId = 'owner') => {
    setDemoState((prev) => ({ ...prev, activePersonaId: personaId }));
    setIsDemoMode(true);
    setAuthReady(true);
  }, []);

  const switchDemoPersona = useCallback(
    (personaId: string) => {
      setDemoState((prev) => {
        const persona = DEMO_PERSONAS.find((p) => p.id === personaId);
        if (!persona) return prev;
        const firstGroup = prev.groups.find((g) =>
          (prev.membersByGroup[g.groupId] ?? []).some((m) => m.uid === persona.user.uid),
        );
        setDemoActiveGroupId(firstGroup?.groupId ?? null);
        return { ...prev, activePersonaId: personaId };
      });
    },
    [],
  );

  const logout = useCallback(async () => {
    if (isDemoMode) {
      setIsDemoMode(false);
      setDemoState(createInitialDemoState());
      setDemoActiveGroupId(createInitialDemoState().groups[0]?.groupId ?? null);
      return;
    }
    await signOut(auth);
  }, [isDemoMode]);

  const createGroup = useCallback(
    async (name: string, description: string): Promise<string> => {
      if (!activeUser) throw new Error('ログインが必要です。');
      if (!name.trim()) throw new Error('グループ名を入力してください。');
      if (!isDemoMode) {
        const gid = await createGroupInFirestore(activeUser, name, description);
        setFbActiveGroupId(gid);
        return gid;
      }
      const gid = generateSafeId('grp');
      const now = Date.now();
      const newGroup: ClubGroup = {
        groupId: gid,
        name: name.trim(),
        description: description.trim(),
        ownerId: activeUser.uid,
        ownerEmail: activeUser.email,
        ownerName: activeUser.displayName,
        subOwnerIds: [],
        memberCount: 1,
        totalSessions: 0,
        createdAtMs: now,
        updatedAtMs: now,
      };
      const ownerMember: GroupMember = {
        uid: activeUser.uid,
        groupId: gid,
        groupOwnerId: activeUser.uid,
        email: activeUser.email,
        displayName: activeUser.displayName,
        label: '代表・顧問',
        role: 'owner',
        inviteId: 'owner_bootstrap',
        photoURL: activeUser.photoURL,
        joinedAtMs: now,
        updatedAtMs: now,
      };
      setDemoState((prev) => ({
        ...prev,
        groups: [newGroup, ...prev.groups],
        membersByGroup: { ...prev.membersByGroup, [gid]: [ownerMember] },
        sessionsByGroup: { ...prev.sessionsByGroup, [gid]: [] },
        recordsByGroup: { ...prev.recordsByGroup, [gid]: [] },
      }));
      setDemoActiveGroupId(gid);
      return gid;
    },
    [activeUser, isDemoMode],
  );

  const sendInviteEmailViaApi = useCallback(
    async (params: {
      toEmail: string;
      groupName: string;
      inviterName: string;
      label: string;
      inviteId: string;
      inviteCode: string;
    }): Promise<EmailDeliveryResult> => {
      if (isDemoMode) {
        return {
          delivered: true,
          configured: true,
          provider: 'demo',
          message: `${params.toEmail} 宛てに招待メールを自動送信しました（デモ環境）`,
        };
      }
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          return {
            delivered: false,
            configured: serverEmailConfigured,
            error: '認証トークンを取得できませんでした。',
          };
        }
        const resp = await fetch('/api/invites/send-email', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(params),
        });
        const data = (await resp.json()) as EmailDeliveryResult;
        return data;
      } catch (err) {
        return {
          delivered: false,
          configured: serverEmailConfigured,
          error: err instanceof Error ? err.message : 'メール自動送信リクエストに失敗しました。',
        };
      }
    },
    [isDemoMode, serverEmailConfigured],
  );

  const inviteMember = useCallback(
    async (
      email: string,
      label: string,
    ): Promise<{ inviteId: string; inviteCode: string; emailDelivery: EmailDeliveryResult }> => {
      if (!activeUser || !activeGroup || !canManage) {
        throw new Error('親・副親アカウントのみメンバーを招待できます。');
      }
      if (!isValidEmailAddress(email)) {
        throw new Error('有効なメールアドレスを入力してください。');
      }
      const emailLower = normalizeEmail(email);
      if (members.some((m) => normalizeEmail(m.email) === emailLower)) {
        throw new Error('このメールアドレスはすでにメンバー登録されています。');
      }
      let inviteId: string;
      let inviteCode: string;

      if (!isDemoMode) {
        const created = await inviteMemberInFirestore(activeGroup, activeUser, emailLower, label);
        inviteId = created.inviteId;
        inviteCode = created.inviteCode;
      } else {
        inviteId = generateSafeId('inv');
        inviteCode = generateSecurityToken(6);
        const now = Date.now();
        const inv: GroupInvite = {
          inviteId,
          groupId: activeGroup.groupId,
          groupName: activeGroup.name,
          groupOwnerId: activeGroup.ownerId,
          email: emailLower,
          label: label.trim(),
          status: 'pending',
          invitedByUid: activeUser.uid,
          invitedByEmail: activeUser.email,
          inviteCode,
          createdAtMs: now,
          expiresAtMs: now + 7 * 86400_000,
        };
        setDemoState((prev) => ({
          ...prev,
          invites: [inv, ...prev.invites],
        }));
      }

      const emailDelivery = await sendInviteEmailViaApi({
        toEmail: emailLower,
        groupName: activeGroup.name,
        inviterName: activeUser.displayName,
        label: label.trim(),
        inviteId,
        inviteCode,
      });

      return { inviteId, inviteCode, emailDelivery };
    },
    [activeUser, activeGroup, canManage, members, isDemoMode, sendInviteEmailViaApi],
  );

  const resendInviteEmail = useCallback(
    async (invite: GroupInvite): Promise<EmailDeliveryResult> => {
      if (!activeUser || !canManage || !invite.inviteCode) {
        throw new Error('招待コードが見つかりません。');
      }
      return sendInviteEmailViaApi({
        toEmail: invite.email,
        groupName: invite.groupName,
        inviterName: activeUser.displayName,
        label: invite.label,
        inviteId: invite.inviteId,
        inviteCode: invite.inviteCode,
      });
    },
    [activeUser, canManage, sendInviteEmailViaApi],
  );

  const applyJoinedGroupOptimistically = useCallback(
    (group: ClubGroup | null, groupId: string, groupName: string) => {
      if (group) {
        setFbGroupsMap((prev) => ({ ...prev, [group.groupId]: group }));
        setFbResolvedGroupIds((prev) => ({ ...prev, [group.groupId]: true }));
      }
      setFbMemberships((prev) => {
        if (prev.some((m) => m.groupId === groupId)) return prev;
        return [
          { groupId, groupName: group?.name || groupName, joinedAtMs: Date.now() },
          ...prev,
        ];
      });
      setFbActiveGroupId(groupId);
    },
    [],
  );

  const acceptInvite = useCallback(
    async (invite: GroupInvite, code: string): Promise<void> => {
      if (!activeUser) throw new Error('ログインが必要です。');
      const cleanCode = code.trim().toUpperCase();
      if (!cleanCode) throw new Error('メールに記載された認証コードを入力してください。');
      if (normalizeEmail(activeUser.email) !== normalizeEmail(invite.email)) {
        throw new Error('招待先のメールアドレスとログイン中のアカウントが一致しません。');
      }
      if (!isDemoMode) {
        const res = await acceptInviteInFirestore(activeUser, invite, cleanCode);
        applyJoinedGroupOptimistically(res.group, invite.groupId, invite.groupName);
        return;
      }
      if (invite.inviteCode && cleanCode !== invite.inviteCode.toUpperCase()) {
        throw new Error('認証コードが正しくありません。メール通知の6桁コードをご確認ください。');
      }
      const now = Date.now();
      setDemoState((prev) => {
        const existingMembers = prev.membersByGroup[invite.groupId] ?? [];
        if (existingMembers.some((m) => m.uid === activeUser.uid)) {
          return prev;
        }
        const newMember: GroupMember = {
          uid: activeUser.uid,
          groupId: invite.groupId,
          groupOwnerId: invite.groupOwnerId,
          email: activeUser.email,
          displayName: activeUser.displayName,
          label: invite.label || '',
          role: 'member',
          inviteId: invite.inviteId,
          photoURL: activeUser.photoURL,
          joinedAtMs: now,
          updatedAtMs: now,
        };
        return {
          ...prev,
          groups: prev.groups.map((g) =>
            g.groupId === invite.groupId
              ? { ...g, memberCount: g.memberCount + 1, updatedAtMs: now }
              : g,
          ),
          membersByGroup: {
            ...prev.membersByGroup,
            [invite.groupId]: [...existingMembers, newMember],
          },
          invites: prev.invites.map((i) =>
            i.inviteId === invite.inviteId ? { ...i, status: 'accepted', acceptedAtMs: now } : i,
          ),
        };
      });
      setDemoActiveGroupId(invite.groupId);
    },
    [activeUser, isDemoMode, applyJoinedGroupOptimistically],
  );

  const acceptInviteByIdAndCode = useCallback(
    async (
      inviteId: string,
      code: string,
    ): Promise<{ groupId: string; groupName: string; alreadyMember?: boolean }> => {
      if (!activeUser) throw new Error('ログインが必要です。');
      let target: GroupInvite | null =
        myPendingInvites.find((inv) => inv.inviteId === inviteId) ?? null;

      if (!target && !isDemoMode) {
        target = await fetchInviteByIdInFirestore(inviteId);
      } else if (!target && isDemoMode) {
        target = demoState.invites.find((inv) => inv.inviteId === inviteId) ?? null;
      }

      if (!target) {
        throw new Error('該当する招待が見つからないか、現在のアカウント宛てではありません。');
      }
      if (target.status === 'accepted') {
        setActiveGroupId(target.groupId);
        return { groupId: target.groupId, groupName: target.groupName, alreadyMember: true };
      }
      if (target.status !== 'pending') {
        throw new Error('この招待は管理者によって取り消されています。');
      }
      await acceptInvite(target, code);
      return { groupId: target.groupId, groupName: target.groupName, alreadyMember: false };
    },
    [activeUser, myPendingInvites, isDemoMode, demoState.invites, acceptInvite, setActiveGroupId],
  );

  const createOrRotateGroupJoinToken = useCallback(
    async (allowedDomain: string): Promise<GroupJoinToken> => {
      if (!activeUser || !activeGroup || !canManage) {
        throw new Error('親・副親アカウントのみ招待用QRコードを発行できます。');
      }
      if (!isDemoMode) {
        return createOrRotateGroupJoinTokenInFirestore(activeGroup, activeGroup.ownerId, allowedDomain);
      }
      const cleanDomain = normalizeAllowedDomain(allowedDomain);
      const now = Date.now();
      const nextToken: GroupJoinToken = {
        joinToken: generateSecurityToken(16),
        groupId: activeGroup.groupId,
        groupName: activeGroup.name,
        groupOwnerId: activeGroup.ownerId,
        enabled: true,
        allowedDomain: cleanDomain,
        createdAtMs: now,
        expiresAtMs: now + 7 * 86400_000,
        updatedAtMs: now,
      };
      setDemoState((prev) => ({
        ...prev,
        joinTokensByGroup: {
          ...prev.joinTokensByGroup,
          [activeGroup.groupId]: nextToken,
        },
      }));
      return nextToken;
    },
    [activeUser, activeGroup, canManage, isDemoMode],
  );

  const toggleGroupJoinToken = useCallback(
    async (enabled: boolean, allowedDomain: string): Promise<void> => {
      if (!activeUser || !activeGroup || !canManage || !groupJoinToken) {
        throw new Error('招待用QRコードが見つかりません。');
      }
      if (!isDemoMode) {
        await updateGroupJoinTokenInFirestore(groupJoinToken.joinToken, enabled, allowedDomain);
        return;
      }
      const cleanDomain = normalizeAllowedDomain(allowedDomain);
      const now = Date.now();
      setDemoState((prev) => ({
        ...prev,
        joinTokensByGroup: {
          ...prev.joinTokensByGroup,
          [activeGroup.groupId]: {
            ...groupJoinToken,
            enabled,
            allowedDomain: cleanDomain,
            updatedAtMs: now,
          },
        },
      }));
    },
    [activeUser, activeGroup, canManage, groupJoinToken, isDemoMode],
  );

  const joinGroupWithToken = useCallback(
    async (
      joinToken: string,
    ): Promise<{ groupId: string; groupName: string; alreadyMember?: boolean }> => {
      if (!activeUser) throw new Error('ログインが必要です。');
      const clean = joinToken.trim().toUpperCase();
      if (!isDemoMode) {
        const res = await joinGroupWithTokenInFirestore(activeUser, clean);
        applyJoinedGroupOptimistically(res.group, res.groupId, res.groupName);
        return {
          groupId: res.groupId,
          groupName: res.groupName,
          alreadyMember: res.alreadyMember,
        };
      }

      const tokenDoc = Object.values(demoState.joinTokensByGroup).find(
        (t) => t.joinToken === clean,
      );
      if (!tokenDoc) {
        throw new Error('招待用QRコードが見つからないか、無効化されています。');
      }
      if (!tokenDoc.enabled) {
        throw new Error('この招待用QRコードは管理者により一時停止されています。');
      }
      if (Date.now() > tokenDoc.expiresAtMs) {
        throw new Error('この招待用QRコードの有効期限が切れています。');
      }
      const emailLower = normalizeEmail(activeUser.email);
      if (tokenDoc.allowedDomain) {
        const dom = emailLower.split('@')[1] ?? '';
        if (dom !== tokenDoc.allowedDomain) {
          throw new Error(`この招待QRは @${tokenDoc.allowedDomain} のGoogleアカウント限定です。`);
        }
      }
      const existingMembers = demoState.membersByGroup[tokenDoc.groupId] ?? [];
      if (existingMembers.some((m) => m.uid === activeUser.uid)) {
        setDemoActiveGroupId(tokenDoc.groupId);
        return { groupId: tokenDoc.groupId, groupName: tokenDoc.groupName, alreadyMember: true };
      }

      const now = Date.now();
      const newMember: GroupMember = {
        uid: activeUser.uid,
        groupId: tokenDoc.groupId,
        groupOwnerId: tokenDoc.groupOwnerId,
        email: emailLower,
        displayName: activeUser.displayName,
        label: '',
        role: 'member',
        inviteId: tokenDoc.joinToken,
        photoURL: activeUser.photoURL,
        joinedAtMs: now,
        updatedAtMs: now,
      };
      setDemoState((prev) => ({
        ...prev,
        groups: prev.groups.map((g) =>
          g.groupId === tokenDoc.groupId
            ? { ...g, memberCount: g.memberCount + 1, updatedAtMs: now }
            : g,
        ),
        membersByGroup: {
          ...prev.membersByGroup,
          [tokenDoc.groupId]: [...(prev.membersByGroup[tokenDoc.groupId] ?? []), newMember],
        },
      }));
      setDemoActiveGroupId(tokenDoc.groupId);
      return { groupId: tokenDoc.groupId, groupName: tokenDoc.groupName };
    },
    [activeUser, isDemoMode, demoState, applyJoinedGroupOptimistically],
  );

  const revokeInvite = useCallback(
    async (inviteId: string) => {
      if (!canManage) throw new Error('親・副親アカウントのみ招待を取り消せます。');
      if (!isDemoMode) {
        await revokeInviteInFirestore(inviteId);
        return;
      }
      setDemoState((prev) => ({
        ...prev,
        invites: prev.invites.map((i) =>
          i.inviteId === inviteId ? { ...i, status: 'revoked' } : i,
        ),
      }));
    },
    [canManage, isDemoMode],
  );

  const removeMember = useCallback(
    async (targetUid: string) => {
      if (!activeGroup || !canManage || !activeUser) {
        throw new Error('親・副親アカウントのみメンバーを削除できます。');
      }
      if (targetUid === activeUser.uid) {
        throw new Error('自分自身を削除することはできません。');
      }
      if (targetUid === activeGroup.ownerId) {
        throw new Error('親アカウントを削除することはできません。');
      }
      const targetMember = members.find((m) => m.uid === targetUid);
      if (targetMember?.role === 'sub_owner' && !isOwner) {
        throw new Error('副親アカウントの削除は親アカウントのみ行えます。先に副親を外してください。');
      }
      if (!isDemoMode) {
        await removeMemberInFirestore(activeGroup.groupId, targetUid);
        return;
      }
      setDemoState((prev) => ({
        ...prev,
        groups: prev.groups.map((g) =>
          g.groupId === activeGroup.groupId
            ? { ...g, memberCount: Math.max(1, g.memberCount - 1) }
            : g,
        ),
        membersByGroup: {
          ...prev.membersByGroup,
          [activeGroup.groupId]: (prev.membersByGroup[activeGroup.groupId] ?? []).filter(
            (m) => m.uid !== targetUid,
          ),
        },
      }));
    },
    [activeGroup, canManage, isOwner, activeUser, members, isDemoMode],
  );

  const transferOwnership = useCallback(
    async (newOwnerUid: string) => {
      if (!activeGroup || !isOwner || !activeUser) {
        throw new Error('親アカウントのみ権限を譲渡できます。');
      }
      const target = members.find((m) => m.uid === newOwnerUid);
      if (!target || target.uid === activeUser.uid) {
        throw new Error('譲渡先の有効なメンバーを選択してください。');
      }
      if (!isDemoMode) {
        await transferOwnershipInFirestore(activeGroup, activeUser.uid, target);
        return;
      }
      const now = Date.now();
      setDemoState((prev) => {
        const gid = activeGroup.groupId;
        return {
          ...prev,
          groups: prev.groups.map((g) =>
            g.groupId === gid
              ? {
                  ...g,
                  ownerId: target.uid,
                  ownerEmail: target.email,
                  ownerName: target.displayName,
                  subOwnerIds: (g.subOwnerIds ?? []).filter(
                    (id) => id !== target.uid && id !== activeUser.uid,
                  ),
                  updatedAtMs: now,
                }
              : g,
          ),
          membersByGroup: {
            ...prev.membersByGroup,
            [gid]: (prev.membersByGroup[gid] ?? []).map((m) => ({
              ...m,
              groupOwnerId: target.uid,
              role:
                m.uid === target.uid
                  ? 'owner'
                  : m.uid === activeUser.uid
                    ? 'member'
                    : m.role,
              updatedAtMs: now,
            })),
          },
          sessionsByGroup: {
            ...prev.sessionsByGroup,
            [gid]: (prev.sessionsByGroup[gid] ?? []).map((s) => ({
              ...s,
              groupOwnerId: target.uid,
            })),
          },
          recordsByGroup: {
            ...prev.recordsByGroup,
            [gid]: (prev.recordsByGroup[gid] ?? []).map((r) => ({
              ...r,
              groupOwnerId: target.uid,
            })),
          },
          invites: prev.invites.map((inv) =>
            inv.groupId === gid ? { ...inv, groupOwnerId: target.uid } : inv,
          ),
          joinTokensByGroup: prev.joinTokensByGroup[gid]
            ? {
                ...prev.joinTokensByGroup,
                [gid]: {
                  ...prev.joinTokensByGroup[gid],
                  groupOwnerId: target.uid,
                  updatedAtMs: now,
                },
              }
            : prev.joinTokensByGroup,
        };
      });
    },
    [activeGroup, isOwner, activeUser, members, isDemoMode],
  );

  const setSubOwner = useCallback(
    async (targetUid: string, makeSubOwner: boolean) => {
      if (!activeGroup || !isOwner || !activeUser) {
        throw new Error('副親アカウントの追加・解除は親アカウントのみ行えます。');
      }
      const target = members.find((m) => m.uid === targetUid);
      if (!target || target.uid === activeGroup.ownerId) {
        throw new Error('対象の有効なメンバーを選択してください。');
      }
      if (makeSubOwner && target.role === 'sub_owner') {
        throw new Error('すでに副親アカウントです。');
      }
      if (!makeSubOwner && target.role !== 'sub_owner') {
        throw new Error('副親アカウントではありません。');
      }
      if (!isDemoMode) {
        await setSubOwnerInFirestore(activeGroup, targetUid, makeSubOwner);
        return;
      }
      const now = Date.now();
      setDemoState((prev) => ({
        ...prev,
        groups: prev.groups.map((g) =>
          g.groupId === activeGroup.groupId
            ? {
                ...g,
                subOwnerIds: makeSubOwner
                  ? Array.from(new Set([...(g.subOwnerIds ?? []), targetUid]))
                  : (g.subOwnerIds ?? []).filter((id) => id !== targetUid),
                updatedAtMs: now,
              }
            : g,
        ),
        membersByGroup: {
          ...prev.membersByGroup,
          [activeGroup.groupId]: (prev.membersByGroup[activeGroup.groupId] ?? []).map((m) =>
            m.uid === targetUid
              ? { ...m, role: makeSubOwner ? ('sub_owner' as const) : ('member' as const), updatedAtMs: now }
              : m,
          ),
        },
      }));
    },
    [activeGroup, isOwner, activeUser, members, isDemoMode],
  );

  const addSubOwner = useCallback(
    (targetUid: string) => setSubOwner(targetUid, true),
    [setSubOwner],
  );
  const removeSubOwner = useCallback(
    (targetUid: string) => setSubOwner(targetUid, false),
    [setSubOwner],
  );

  const startSession = useCallback(
    async (input: StartSessionInput): Promise<string> => {
      if (!activeGroup || !canManage || !activeUser) {
        throw new Error('親・副親アカウントのみ出席受付を開始できます。');
      }
      if (!input.title.trim()) throw new Error('活動名を入力してください。');
      if (!isDemoMode) {
        return startSessionInFirestore(activeGroup, activeGroup.ownerId, input);
      }
      const sessionId = generateSafeId('sess');
      const now = Date.now();
      const resolvedLateAfterMs =
        typeof input.lateAfterMs === 'number'
          ? Math.max(0, Math.floor(input.lateAfterMs))
          : input.lateAfterMinutes > 0
            ? now + input.lateAfterMinutes * 60_000
            : 0;
      const newSession: AttendanceSession = {
        sessionId,
        groupId: activeGroup.groupId,
        groupOwnerId: activeGroup.ownerId,
        title: input.title.trim(),
        dateKey: formatDateKey(new Date(now)),
        status: 'active',
        activeToken: generateSecurityToken(8),
        previousToken: '',
        tokenExpiresAtMs: now + (input.rotationSeconds + 15) * 1000,
        rotationSeconds: input.rotationSeconds,
        lateAfterMs: resolvedLateAfterMs,
        requireLocation: input.requireLocation,
        locationLat: input.locationLat,
        locationLng: input.locationLng,
        locationRadiusMeters: input.locationRadiusMeters,
        createdAtMs: now,
        updatedAtMs: now,
      };
      setDemoState((prev) => ({
        ...prev,
        groups: prev.groups.map((g) =>
          g.groupId === activeGroup.groupId
            ? { ...g, totalSessions: g.totalSessions + 1, updatedAtMs: now }
            : g,
        ),
        sessionsByGroup: {
          ...prev.sessionsByGroup,
          [activeGroup.groupId]: [newSession, ...(prev.sessionsByGroup[activeGroup.groupId] ?? [])],
        },
      }));
      return sessionId;
    },
    [activeGroup, canManage, activeUser, isDemoMode],
  );

  const launchOneTapQr = useCallback(
    async (groupId: string, options?: LaunchQrOptions): Promise<void> => {
      if (!activeUser) throw new Error('ログインが必要です。');
      const targetGroup = groups.find((g) => g.groupId === groupId);
      if (
        !targetGroup ||
        (targetGroup.ownerId !== activeUser.uid &&
          !(targetGroup.subOwnerIds ?? []).includes(activeUser.uid))
      ) {
        throw new Error('親・副親アカウントのみQR受付を開始できます。');
      }
      setActiveGroupId(groupId);

      const now = Date.now();
      const d = new Date(now);
      const customTitle = options?.title?.trim();
      const resolvedLateAfterMs =
        typeof options?.lateAfterMs === 'number'
          ? Math.max(0, Math.floor(options.lateAfterMs))
          : now + 15 * 60_000;

      // If an active session already exists for this group, optionally update its late cutoff/title and open it
      if (activeSessionByGroup[groupId]) {
        if (options && (typeof options.lateAfterMs === 'number' || customTitle)) {
          if (!isDemoMode) {
            const updated = await updateActiveSessionSettingsInFirestore(groupId, targetGroup.ownerId, {
              lateAfterMs: resolvedLateAfterMs,
              title: customTitle,
            });
            if (updated) return;
          } else {
            setDemoState((prev) => ({
              ...prev,
              sessionsByGroup: {
                ...prev.sessionsByGroup,
                [groupId]: (prev.sessionsByGroup[groupId] ?? []).map((s) =>
                  s.status === 'active'
                    ? {
                        ...s,
                        lateAfterMs: resolvedLateAfterMs,
                        title: customTitle || s.title,
                        updatedAtMs: now,
                      }
                    : s,
                ),
              },
            }));
            return;
          }
        } else {
          return;
        }
      }

      const defaultTitle = customTitle || `出席受付 (${d.getMonth() + 1}/${d.getDate()})`;
      const defaultInput: StartSessionInput = {
        title: defaultTitle,
        rotationSeconds: 30,
        lateAfterMinutes: 15,
        lateAfterMs: resolvedLateAfterMs,
        requireLocation: false,
        locationLat: 35.0,
        locationLng: 139.0,
        locationRadiusMeters: 150,
      };

      if (!isDemoMode) {
        await startSessionInFirestore(targetGroup, targetGroup.ownerId, defaultInput);
        return;
      }

      const sessionId = generateSafeId('sess');
      const newSession: AttendanceSession = {
        sessionId,
        groupId: targetGroup.groupId,
        groupOwnerId: targetGroup.ownerId,
        title: defaultTitle,
        dateKey: formatDateKey(d),
        status: 'active',
        activeToken: generateSecurityToken(8),
        previousToken: '',
        tokenExpiresAtMs: now + 45_000,
        rotationSeconds: 30,
        lateAfterMs: resolvedLateAfterMs,
        requireLocation: false,
        locationLat: 35.0,
        locationLng: 139.0,
        locationRadiusMeters: 150,
        createdAtMs: now,
        updatedAtMs: now,
      };
      setDemoState((prev) => ({
        ...prev,
        groups: prev.groups.map((g) =>
          g.groupId === targetGroup.groupId
            ? { ...g, totalSessions: g.totalSessions + 1, updatedAtMs: now }
            : g,
        ),
        sessionsByGroup: {
          ...prev.sessionsByGroup,
          [targetGroup.groupId]: [newSession, ...(prev.sessionsByGroup[targetGroup.groupId] ?? [])],
        },
      }));
    },
    [activeUser, groups, activeSessionByGroup, isDemoMode, setActiveGroupId],
  );

  const rotateSessionToken = useCallback(
    async (session: AttendanceSession) => {
      if (!activeGroup || !canManage) return;
      if (!isDemoMode) {
        await rotateSessionTokenInFirestore(activeGroup.groupId, session);
        return;
      }
      const now = Date.now();
      const nextToken = generateSecurityToken(8);
      setDemoState((prev) => ({
        ...prev,
        sessionsByGroup: {
          ...prev.sessionsByGroup,
          [activeGroup.groupId]: (prev.sessionsByGroup[activeGroup.groupId] ?? []).map((s) =>
            s.sessionId === session.sessionId
              ? {
                  ...s,
                  previousToken: s.activeToken,
                  activeToken: nextToken,
                  tokenExpiresAtMs: now + (s.rotationSeconds + 15) * 1000,
                  updatedAtMs: now,
                }
              : s,
          ),
        },
      }));
    },
    [activeGroup, canManage, isDemoMode],
  );

  const closeSession = useCallback(
    async (sessionId: string) => {
      if (!activeGroup || !canManage) return;
      if (!isDemoMode) {
        await closeSessionInFirestore(activeGroup.groupId, sessionId);
        return;
      }
      const now = Date.now();
      setDemoState((prev) => ({
        ...prev,
        sessionsByGroup: {
          ...prev.sessionsByGroup,
          [activeGroup.groupId]: (prev.sessionsByGroup[activeGroup.groupId] ?? []).map((s) =>
            s.sessionId === sessionId ? { ...s, status: 'closed', updatedAtMs: now } : s,
          ),
        },
      }));
    },
    [activeGroup, canManage, isDemoMode],
  );

  const checkInWithQr = useCallback(
    async (
      payload: { groupId: string; sessionId: string; token: string },
      method: 'qr' | 'manual_code',
      note: string,
      coords?: { lat: number; lng: number } | null,
    ): Promise<{ status: 'present' | 'late'; sessionTitle: string }> => {
      if (!activeUser) throw new Error('ログインが必要です。');
      if (!isDemoMode) {
        return checkInWithQrInFirestore(activeUser, payload, method, note, coords);
      }
      const targetMembers = demoState.membersByGroup[payload.groupId] ?? [];
      if (!targetMembers.some((m) => m.uid === activeUser.uid)) {
        throw new Error('このグループに参加していないためスキャンできません。');
      }
      const targetSessions = demoState.sessionsByGroup[payload.groupId] ?? [];
      const sess = targetSessions.find((s) => s.sessionId === payload.sessionId);
      if (!sess) throw new Error('出席セッションが見つかりません。');
      if (sess.status !== 'active') throw new Error('この出席受付は終了しています。');
      const tokenUpper = payload.token.toUpperCase();
      if (tokenUpper !== sess.activeToken && tokenUpper !== sess.previousToken) {
        throw new Error('QRコードのトークンが無効または期限切れです。');
      }
      if (sess.requireLocation) {
        if (!coords) throw new Error('位置情報へのアクセスを許可してください。');
        const dist = calculateDistanceMeters(coords.lat, coords.lng, sess.locationLat, sess.locationLng);
        if (dist > sess.locationRadiusMeters) {
          throw new Error(`活動場所から離れています（約${dist}m）。`);
        }
      }
      const existing = (demoState.recordsByGroup[payload.groupId] ?? []).find(
        (r) => r.sessionId === sess.sessionId && r.uid === activeUser.uid,
      );
      if (existing) {
        throw new Error('この活動の出席はすでに記録済みです。');
      }
      const now = Date.now();
      const status = resolveAttendanceStatus(now, sess.lateAfterMs);
      const rec: AttendanceRecord = {
        attendanceId: `${sess.sessionId}_${activeUser.uid}`,
        groupId: payload.groupId,
        groupOwnerId: sess.groupOwnerId,
        sessionId: sess.sessionId,
        sessionTitle: sess.title,
        dateKey: sess.dateKey,
        uid: activeUser.uid,
        memberName: activeUser.displayName,
        memberEmail: activeUser.email,
        status,
        method,
        scannedToken: tokenUpper,
        note: note.trim(),
        scannedAtMs: now,
        updatedAtMs: now,
      };
      setDemoState((prev) => ({
        ...prev,
        recordsByGroup: {
          ...prev.recordsByGroup,
          [payload.groupId]: [rec, ...(prev.recordsByGroup[payload.groupId] ?? [])],
        },
      }));
      return { status, sessionTitle: sess.title };
    },
    [activeUser, isDemoMode, demoState],
  );

  const upsertAttendance = useCallback(
    async (
      session: AttendanceSession,
      member: GroupMember,
      status: AttendanceStatus,
      note: string,
    ) => {
      if (!activeGroup || !canManage || !activeUser) {
        throw new Error('親・副親アカウントのみ出欠記録を編集できます。');
      }
      if (!isDemoMode) {
        await upsertAttendanceByOwnerInFirestore(
          activeGroup.groupId,
          activeGroup.ownerId,
          session,
          member,
          status,
          note,
        );
        return;
      }
      const now = Date.now();
      const attendanceId = `${session.sessionId}_${member.uid}`;
      setDemoState((prev) => {
        const list = prev.recordsByGroup[activeGroup.groupId] ?? [];
        const exists = list.some((r) => r.attendanceId === attendanceId);
        const updatedList = exists
          ? list.map((r) =>
              r.attendanceId === attendanceId
                ? { ...r, status, note: note.trim(), method: 'owner_edit' as const, updatedAtMs: now }
                : r,
            )
          : [
              {
                attendanceId,
                groupId: activeGroup.groupId,
                groupOwnerId: activeGroup.ownerId,
                sessionId: session.sessionId,
                sessionTitle: session.title,
                dateKey: session.dateKey,
                uid: member.uid,
                memberName: member.displayName,
                memberEmail: member.email,
                status,
                method: 'owner_edit' as const,
                scannedToken: '',
                note: note.trim(),
                scannedAtMs: now,
                updatedAtMs: now,
              },
              ...list,
            ];
        return {
          ...prev,
          recordsByGroup: {
            ...prev.recordsByGroup,
            [activeGroup.groupId]: updatedList,
          },
        };
      });
    },
    [activeGroup, canManage, activeUser, isDemoMode],
  );

  const markMemberPresent = useCallback(
    async (member: GroupMember, targetSessionId?: string): Promise<string> => {
      if (!activeGroup || !canManage || !activeUser) {
        throw new Error('親・副親アカウントのみ手動出席を登録できます。');
      }
      const now = Date.now();
      const d = new Date(now);
      let targetSession =
        (targetSessionId ? sessions.find((s) => s.sessionId === targetSessionId) : undefined) ??
        sessions.find((s) => s.status === 'active') ??
        sessions[0] ??
        null;

      if (!targetSession) {
        const manualTitle = `手動出席 (${d.getMonth() + 1}/${d.getDate()})`;
        if (!isDemoMode) {
          targetSession = await createManualAttendanceSessionInFirestore(
            activeGroup,
            activeGroup.ownerId,
            manualTitle,
          );
        } else {
          const newSessionId = generateSafeId('sess');
          const createdSession: AttendanceSession = {
            sessionId: newSessionId,
            groupId: activeGroup.groupId,
            groupOwnerId: activeGroup.ownerId,
            title: manualTitle,
            dateKey: formatDateKey(d),
            status: 'closed',
            activeToken: generateSecurityToken(8),
            previousToken: '',
            tokenExpiresAtMs: now + 60_000,
            rotationSeconds: 30,
            lateAfterMs: 0,
            requireLocation: false,
            locationLat: 35.0,
            locationLng: 139.0,
            locationRadiusMeters: 150,
            createdAtMs: now,
            updatedAtMs: now,
          };
          targetSession = createdSession;
          const attendanceId = `${createdSession.sessionId}_${member.uid}`;
          const newRec: AttendanceRecord = {
            attendanceId,
            groupId: activeGroup.groupId,
            groupOwnerId: activeGroup.ownerId,
            sessionId: createdSession.sessionId,
            sessionTitle: createdSession.title,
            dateKey: createdSession.dateKey,
            uid: member.uid,
            memberName: member.displayName,
            memberEmail: member.email,
            status: 'present',
            method: 'owner_edit',
            scannedToken: '',
            note: '手動出席（管理者）',
            scannedAtMs: now,
            updatedAtMs: now,
          };
          setDemoState((prev) => ({
            ...prev,
            groups: prev.groups.map((g) =>
              g.groupId === activeGroup.groupId
                ? { ...g, totalSessions: g.totalSessions + 1, updatedAtMs: now }
                : g,
            ),
            sessionsByGroup: {
              ...prev.sessionsByGroup,
              [activeGroup.groupId]: [createdSession, ...(prev.sessionsByGroup[activeGroup.groupId] ?? [])],
            },
            recordsByGroup: {
              ...prev.recordsByGroup,
              [activeGroup.groupId]: [newRec, ...(prev.recordsByGroup[activeGroup.groupId] ?? [])],
            },
          }));
          return createdSession.sessionId;
        }
      }

      await upsertAttendance(targetSession, member, 'present', '手動出席（管理者）');
      return targetSession.sessionId;
    },
    [activeGroup, canManage, activeUser, sessions, isDemoMode, upsertAttendance],
  );

  const cancelMemberAttendance = useCallback(
    async (sessionId: string, memberUid: string): Promise<void> => {
      if (!activeGroup || !canManage || !activeUser) {
        throw new Error('親・副親アカウントのみ出席を取り消せます。');
      }
      if (!isDemoMode) {
        await deleteAttendanceByOwnerInFirestore(activeGroup.groupId, sessionId, memberUid);
        return;
      }
      const targetAttendanceId = `${sessionId}_${memberUid}`;
      setDemoState((prev) => ({
        ...prev,
        recordsByGroup: {
          ...prev.recordsByGroup,
          [activeGroup.groupId]: (prev.recordsByGroup[activeGroup.groupId] ?? []).filter(
            (r) => r.attendanceId !== targetAttendanceId && !(r.sessionId === sessionId && r.uid === memberUid),
          ),
        },
      }));
    },
    [activeGroup, canManage, activeUser, isDemoMode],
  );

  const value: ClubContextValue = {
    authReady,
    isDemoMode,
    emailConfigured: isDemoMode ? true : serverEmailConfigured,
    demoPersonaId: demoState.activePersonaId,
    user: activeUser,
    memberships: isDemoMode ? demoMemberships : fbMemberships,
    groups,
    groupsLoading,
    activeSessionByGroup,
    anyActiveDemoSession,
    activeGroupId,
    activeGroup,
    myMemberProfile,
    isOwner,
    isSubOwner,
    canManage,
    isAnyOwner,
    isAnyManager,
    members,
    sessions,
    records,
    groupInvites,
    groupJoinToken,
    myPendingInvites,
    deepLinkInvite,
    clearDeepLinkInvite,
    deepLinkJoinToken,
    clearDeepLinkJoinToken,
    setActiveGroupId,
    loginWithGoogle,
    enterDemoMode,
    switchDemoPersona,
    logout,
    createGroup,
    inviteMember,
    resendInviteEmail,
    acceptInvite,
    acceptInviteByIdAndCode,
    revokeInvite,
    createOrRotateGroupJoinToken,
    toggleGroupJoinToken,
    joinGroupWithToken,
    removeMember,
    transferOwnership,
    addSubOwner,
    removeSubOwner,
    startSession,
    launchOneTapQr,
    rotateSessionToken,
    closeSession,
    checkInWithQr,
    upsertAttendance,
    markMemberPresent,
    cancelMemberAttendance,
  };

  return <ClubContext.Provider value={value}>{children}</ClubContext.Provider>;
}
