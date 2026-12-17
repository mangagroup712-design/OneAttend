import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Mail,
  Maximize2,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import { AttendanceRecord, AttendanceStatus, EmailDeliveryResult, GroupInvite, GroupMember } from '../types/attendance';
import {
  buildInviteShareLink,
  calculateMemberStats,
  encodeJoinQrLink,
  formatAppError,
  formatTimestampJa,
} from '../utils/attendanceLogic';
import { generateQrPngDataUrl, QrCodeDisplay } from './QrCodeCanvas';

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

function MemberAvatar({ member }: { member: GroupMember }) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [member.photoURL]);

  const initial = (member.displayName || member.email || '?').trim().charAt(0).toUpperCase();

  if (member.photoURL && !imgFailed) {
    return (
      <img
        src={member.photoURL}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="w-9 h-9 rounded-full object-cover shrink-0 border border-[color:color-mix(in_srgb,var(--ink)_15%,transparent)] bg-white"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="w-9 h-9 rounded-full shrink-0 flex items-center justify-center text-xs font-bold border border-[color:color-mix(in_srgb,var(--leaf)_25%,transparent)] bg-[color:color-mix(in_srgb,var(--lime)_26%,white)] text-[color:var(--moss)]"
    >
      {initial}
    </div>
  );
}

const SESSION_STATUS_TEXT: Record<AttendanceStatus, { label: string; className: string }> = {
  present: { label: '出席', className: 'font-semibold text-[color:var(--leaf)]' },
  late: { label: '遅刻', className: 'font-semibold text-[color:var(--warn)]' },
  excused: { label: '公欠', className: 'font-medium text-[color:var(--moss)]' },
  absent: { label: '欠席', className: 'font-semibold text-[color:var(--error)]' },
};

export function MemberManagementPanel() {
  const {
    user,
    isDemoMode,
    emailConfigured,
    activeGroup,
    isOwner,
    canManage,
    members,
    sessions,
    records,
    groupInvites,
    groupJoinToken,
    inviteMember,
    resendInviteEmail,
    revokeInvite,
    createOrRotateGroupJoinToken,
    toggleGroupJoinToken,
    removeMember,
    transferOwnership,
    addSubOwner,
    removeSubOwner,
    markMemberPresent,
    cancelMemberAttendance,
  } = useClub();

  // Member table target session & feedback
  const defaultSessionId = useMemo(() => {
    return sessions.find((s) => s.status === 'active')?.sessionId ?? sessions[0]?.sessionId ?? '';
  }, [sessions]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>(defaultSessionId);

  useEffect(() => {
    if (!sessions.length) {
      setSelectedSessionId('');
      return;
    }
    if (!selectedSessionId || !sessions.some((s) => s.sessionId === selectedSessionId)) {
      setSelectedSessionId(defaultSessionId);
    }
  }, [sessions, selectedSessionId, defaultSessionId]);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [menuBusyUid, setMenuBusyUid] = useState<string | null>(null);

  // Horizontal 3-dot portal menu state
  const [openMenu, setOpenMenu] = useState<{
    uid: string;
    top: number;
    right: number;
    openUpward: boolean;
  } | null>(null);
  const menuPopoverRef = useRef<HTMLDivElement | null>(null);

  // Delete confirmation modal state
  const [confirmDeleteMember, setConfirmDeleteMember] = useState<GroupMember | null>(null);
  const [deletingMember, setDeletingMember] = useState(false);

  // Group Join QR state
  const [allowedDomainInput, setAllowedDomainInput] = useState(
    groupJoinToken?.allowedDomain ?? '',
  );
  const [joinQrBusy, setJoinQrBusy] = useState(false);
  const [joinQrError, setJoinQrError] = useState<string | null>(null);
  const [joinQrNotice, setJoinQrNotice] = useState<string | null>(null);
  const [showLargeJoinQr, setShowLargeJoinQr] = useState(false);

  useEffect(() => {
    setAllowedDomainInput(groupJoinToken?.allowedDomain ?? '');
  }, [groupJoinToken?.joinToken, groupJoinToken?.allowedDomain]);

  // Email Invitation state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteLabel, setInviteLabel] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [createdInvite, setCreatedInvite] = useState<{
    email: string;
    inviteId: string;
    inviteCode: string;
    emailDelivery: EmailDeliveryResult;
  } | null>(null);
  const [resendingInviteId, setResendingInviteId] = useState<string | null>(null);
  const [resendFeedback, setResendFeedback] = useState<{
    inviteId: string;
    result: EmailDeliveryResult;
  } | null>(null);
  const [qrModalInvite, setQrModalInvite] = useState<GroupInvite | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Ownership transfer / sub-owner state
  const [permissionOperation, setPermissionOperation] = useState<'transfer' | 'add_sub_owner'>('transfer');
  const [targetTransferUid, setTargetTransferUid] = useState('');
  const [confirmGroupName, setConfirmGroupName] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferSuccess, setTransferSuccess] = useState<string | null>(null);
  const [removingSubOwnerUid, setRemovingSubOwnerUid] = useState<string | null>(null);

  // Close 3-dot dropdown on outside click, Escape, scroll, or resize
  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (menuPopoverRef.current && target && menuPopoverRef.current.contains(target)) {
        return;
      }
      if (
        target instanceof Element &&
        target.closest(`[data-member-menu-trigger="${openMenu.uid}"]`)
      ) {
        return;
      }
      setOpenMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const handleViewportChange = () => setOpenMenu(null);

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [openMenu]);

  const memberSummaries = useMemo(
    () => calculateMemberStats(members, sessions, records),
    [members, sessions, records],
  );
  const summaryMap = useMemo(
    () => new Map(memberSummaries.map((s) => [s.uid, s])),
    [memberSummaries],
  );

  const selectedSessionRecordByUid = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    if (!selectedSessionId) return map;
    for (const r of records) {
      if (r.sessionId === selectedSessionId) {
        map.set(r.uid, r);
      }
    }
    return map;
  }, [records, selectedSessionId]);

  const transferableMembers = useMemo(
    () => members.filter((m) => m.uid !== user?.uid),
    [members, user],
  );
  const subOwnerCandidates = useMemo(
    () => members.filter((m) => m.uid !== user?.uid && m.role === 'member'),
    [members, user],
  );
  const subOwners = useMemo(
    () => members.filter((m) => m.role === 'sub_owner'),
    [members],
  );

  if (!canManage || !activeGroup) {
    return (
      <div className="oa-surface p-6 text-sm text-[color:var(--moss)]">
        メンバー管理・招待はグループの親・副親アカウントのみ利用できます。
      </div>
    );
  }

  const joinUrl =
    groupJoinToken && typeof window !== 'undefined'
      ? encodeJoinQrLink(window.location.origin, groupJoinToken.joinToken)
      : '';

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const toggleMemberMenu = (uid: string, buttonEl: HTMLButtonElement) => {
    if (openMenu?.uid === uid) {
      setOpenMenu(null);
      return;
    }
    const rect = buttonEl.getBoundingClientRect();
    const estimatedMenuHeight = 168;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedMenuHeight && rect.top > estimatedMenuHeight;
    setOpenMenu({
      uid,
      top: openUpward ? rect.top - 6 : rect.bottom + 6,
      right: Math.max(12, window.innerWidth - rect.right),
      openUpward,
    });
  };

  const handleMarkPresent = async (member: GroupMember) => {
    setActionError(null);
    setActionNotice(null);
    setOpenMenu(null);
    setMenuBusyUid(member.uid);
    try {
      const usedSessionId = await markMemberPresent(member, selectedSessionId || undefined);
      setSelectedSessionId(usedSessionId);
      setActionNotice(`「${member.displayName}」を手動で出席として記録しました。`);
    } catch (err) {
      setActionError(formatAppError(err, '手動出席の記録に失敗しました。'));
    } finally {
      setMenuBusyUid(null);
    }
  };

  const handleCancelAttendance = async (member: GroupMember) => {
    if (!selectedSessionId) return;
    setActionError(null);
    setActionNotice(null);
    setOpenMenu(null);
    setMenuBusyUid(member.uid);
    try {
      await cancelMemberAttendance(selectedSessionId, member.uid);
      setActionNotice(`「${member.displayName}」の出席を取り消しました。`);
    } catch (err) {
      setActionError(formatAppError(err, '出席の取り消しに失敗しました。'));
    } finally {
      setMenuBusyUid(null);
    }
  };

  const handleConfirmDeleteMember = async () => {
    if (!confirmDeleteMember) return;
    setActionError(null);
    setActionNotice(null);
    setDeletingMember(true);
    try {
      const targetName = confirmDeleteMember.displayName;
      await removeMember(confirmDeleteMember.uid);
      setConfirmDeleteMember(null);
      setActionNotice(`「${targetName}」をグループから削除しました。`);
    } catch (err) {
      setActionError(formatAppError(err, 'メンバーの削除に失敗しました。'));
      setConfirmDeleteMember(null);
    } finally {
      setDeletingMember(false);
    }
  };

  const handleDownloadJoinQrPng = async () => {
    if (!joinUrl) return;
    try {
      const dataUrl = await generateQrPngDataUrl(joinUrl, 640);
      const a = document.createElement('a');
      a.href = dataUrl;
      const safeName = (activeGroup.name || 'oneattend').replace(/[\\/:*?"<>|]/g, '_');
      a.download = `${safeName}_invite_qr.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      setJoinQrError('QR画像の書き出しに失敗しました。');
    }
  };

  const handleIssueOrRotateJoinQr = async () => {
    setJoinQrError(null);
    setJoinQrNotice(null);
    setJoinQrBusy(true);
    try {
      const next = await createOrRotateGroupJoinToken(allowedDomainInput);
      setJoinQrNotice(
        `新しい招待用QRコード（トークン: ${next.joinToken}）を発行しました。以前のQRは無効化されています。`,
      );
    } catch (err) {
      setJoinQrError(formatAppError(err, '招待QRの発行に失敗しました。'));
    } finally {
      setJoinQrBusy(false);
    }
  };

  const handleSaveJoinQrSettings = async (nextEnabled: boolean) => {
    setJoinQrError(null);
    setJoinQrNotice(null);
    setJoinQrBusy(true);
    try {
      await toggleGroupJoinToken(nextEnabled, allowedDomainInput);
      setJoinQrNotice(
        nextEnabled
          ? '招待用QRコードの設定を保存し、受付を有効にしました。'
          : '招待用QRコードを一時停止しました。',
      );
    } catch (err) {
      setJoinQrError(formatAppError(err, '招待QR設定の更新に失敗しました。'));
    } finally {
      setJoinQrBusy(false);
    }
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    setCreatedInvite(null);
    if (!inviteEmail.trim()) {
      setInviteError('招待するメンバーのメールアドレスを入力してください。');
      return;
    }
    setInviting(true);
    try {
      const target = inviteEmail.trim().toLowerCase();
      const res = await inviteMember(target, inviteLabel);
      setCreatedInvite({
        email: target,
        inviteId: res.inviteId,
        inviteCode: res.inviteCode,
        emailDelivery: res.emailDelivery,
      });
      setInviteEmail('');
      setInviteLabel('');
    } catch (err) {
      setInviteError(formatAppError(err, '招待の作成に失敗しました。'));
    } finally {
      setInviting(false);
    }
  };

  const handleResendEmail = async (inv: GroupInvite) => {
    setResendFeedback(null);
    setResendingInviteId(inv.inviteId);
    try {
      const result = await resendInviteEmail(inv);
      setResendFeedback({ inviteId: inv.inviteId, result });
    } catch (err) {
      setResendFeedback({
        inviteId: inv.inviteId,
        result: {
          delivered: false,
          configured: emailConfigured,
          error: formatAppError(err, '再送信に失敗しました。'),
        },
      });
    } finally {
      setResendingInviteId(null);
    }
  };

  const buildMailtoHref = (email: string, inviteId: string, inviteCode: string) => {
    const shareLink = buildInviteShareLink(window.location.origin, inviteId, inviteCode);
    const subject = encodeURIComponent(`【OneAttend / ${activeGroup.name}】出欠管理グループへの招待`);
    const body = encodeURIComponent(
      `${activeGroup.name} の出欠管理グループ（OneAttend）に招待されました。\n\n` +
        `1. 下のリンクからアプリを開き、招待されたGoogleアカウント（${email}）でログインしてください。\n` +
        `${shareLink}\n\n` +
        `2. 認証コード欄に以下の6桁コードを入力して「認証して参加する」を押してください。\n` +
        `認証コード: ${inviteCode}\n`,
    );
    return `mailto:${encodeURIComponent(email)}?subject=${subject}&body=${body}`;
  };

  const handlePermissionOperation = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    setTransferSuccess(null);
    if (!targetTransferUid) {
      setTransferError(
        permissionOperation === 'transfer'
          ? '譲渡先のメンバーを選択してください。'
          : '副親にするメンバーを選択してください。',
      );
      return;
    }
    if (permissionOperation === 'transfer' && confirmGroupName.trim() !== activeGroup.name) {
      setTransferError(`確認のためグループ名「${activeGroup.name}」を正確に入力してください。`);
      return;
    }
    setTransferring(true);
    try {
      if (permissionOperation === 'transfer') {
        await transferOwnership(targetTransferUid);
        setTransferSuccess('親アカウント権限を譲渡しました。');
      } else {
        await addSubOwner(targetTransferUid);
        setTransferSuccess('副親アカウントとして追加しました。');
      }
      setConfirmGroupName('');
      setTargetTransferUid('');
    } catch (err) {
      setTransferError(
        formatAppError(
          err,
          permissionOperation === 'transfer' ? '権限譲渡に失敗しました。' : '副親の追加に失敗しました。',
        ),
      );
    } finally {
      setTransferring(false);
    }
  };

  const handleRemoveSubOwner = async (member: GroupMember) => {
    if (!window.confirm(`「${member.displayName}」を副親アカウントから外しますか？`)) return;
    setRemovingSubOwnerUid(member.uid);
    setTransferError(null);
    setTransferSuccess(null);
    try {
      await removeSubOwner(member.uid);
      setTransferSuccess('副親アカウントを解除しました。');
    } catch (err) {
      setTransferError(formatAppError(err, '副親の解除に失敗しました。'));
    } finally {
      setRemovingSubOwnerUid(null);
    }
  };

  const pendingInvites = groupInvites.filter((i) => i.status === 'pending');
  const activeMenuMember = openMenu ? members.find((m) => m.uid === openMenu.uid) ?? null : null;
  const activeMenuRecord = activeMenuMember
    ? selectedSessionRecordByUid.get(activeMenuMember.uid)
    : undefined;
  const activeMenuAttended = Boolean(
    activeMenuRecord && (activeMenuRecord.status === 'present' || activeMenuRecord.status === 'late'),
  );
  const activeMenuIsOwner = Boolean(
    activeMenuMember &&
      (activeMenuMember.role === 'owner' ||
        activeMenuMember.uid === activeGroup.ownerId ||
        activeMenuMember.uid === user?.uid ||
        (activeMenuMember.role === 'sub_owner' && !isOwner)),
  );

  return (
    <div className="space-y-6">
      {/* 1. Joined Members Table (Placed ABOVE invitation sections) */}
      <section className="oa-surface p-6 space-y-4" data-testid="members-list-section">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[color:var(--ink)]">
              参加メンバー一覧（{members.length}名）
            </h2>
            <p className="text-xs text-[color:var(--moss)] mt-0.5">
              QR読み取りエラー時は各行右端の「⋯」から手動出席・出席取り消し・メンバー削除を行えます。
            </p>
          </div>

          {sessions.length > 0 ? (
            <div className="flex items-center gap-2">
              <label
                htmlFor="member-target-session"
                className="text-xs font-medium text-[color:var(--moss)] whitespace-nowrap"
              >
                対象の活動:
              </label>
              <select
                id="member-target-session"
                aria-label="対象の活動"
                value={selectedSessionId}
                onChange={(e) => setSelectedSessionId(e.target.value)}
                className="px-3 py-1.5 text-xs max-w-[240px]"
              >
                {sessions.map((s) => (
                  <option key={s.sessionId} value={s.sessionId}>
                    {s.dateKey} · {s.title}
                    {s.status === 'active' ? '（受付中）' : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="text-xs text-[color:var(--moss)]">
              活動前（「⋯」→ 出席 で手動記録可）
            </span>
          )}
        </div>

        {actionError && (
          <div role="alert" className="oa-banner-error p-3 text-xs font-medium">
            {actionError}
          </div>
        )}
        {actionNotice && (
          <div role="status" className="oa-banner-ok p-3 text-xs font-medium">
            {actionNotice}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[color:color-mix(in_srgb,var(--ink)_12%,transparent)] text-xs text-[color:var(--moss)]">
                <th className="py-2.5 pr-4 font-medium">メンバー</th>
                <th className="py-2.5 pr-4 font-medium">メールアドレス</th>
                <th className="py-2.5 pr-4 font-medium">区分</th>
                <th className="py-2.5 pr-4 font-medium">対象回の状況</th>
                <th className="py-2.5 pr-4 font-medium text-right">出席率</th>
                <th className="py-2.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] text-sm">
              {members.map((m) => {
                const stat = summaryMap.get(m.uid);
                const rec = selectedSessionRecordByUid.get(m.uid);
                const statusInfo = rec ? SESSION_STATUS_TEXT[rec.status] : null;
                const isMenuOpen = openMenu?.uid === m.uid;
                const isBusy = menuBusyUid === m.uid;

                return (
                  <tr key={m.uid} className="hover:bg-white/60 transition-colors">
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <div className="flex items-center gap-3">
                        <MemberAvatar member={m} />
                        <div className="min-w-0">
                          <div className="font-medium text-[color:var(--ink)]">{m.displayName}</div>
                          {m.label && <div className="text-xs text-[color:var(--moss)]">{m.label}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 pr-4 text-xs font-mono text-[color:var(--moss)] whitespace-nowrap">
                      {m.email}
                    </td>
                    <td className="py-3 pr-4 text-xs whitespace-nowrap">
                      {m.role === 'owner' ? (
                        <span className="font-semibold text-[color:var(--leaf)]">親アカウント</span>
                      ) : m.role === 'sub_owner' ? (
                        <span className="font-semibold text-[color:var(--warn)]">副親</span>
                      ) : (
                        <span className="text-[color:var(--moss)]">メンバー</span>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-xs whitespace-nowrap">
                      {statusInfo ? (
                        <span className={statusInfo.className}>{statusInfo.label}</span>
                      ) : (
                        <span className="text-[color:color-mix(in_srgb,var(--ink)_45%,transparent)]">
                          {selectedSessionId ? '未記録' : '—'}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-[color:var(--ink)]">
                        {stat?.attendanceRate ?? 0}%
                      </span>
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={isBusy}
                        data-member-menu-trigger={m.uid}
                        aria-label={`${m.displayName} の操作メニュー`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        onClick={(e) => toggleMemberMenu(m.uid, e.currentTarget)}
                        className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-[color:var(--moss)] hover:text-[color:var(--ink)] hover:bg-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] transition-colors disabled:opacity-45"
                      >
                        <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Owner Setup & Environment Checklist (Makes side setup clear & effortless) */}
      <section
        aria-label="導入設定・動作チェック"
        data-testid="owner-setup-guide"
        className="oa-surface p-5 sm:p-6 space-y-3.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <Settings className="w-5 h-5 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[color:var(--ink)]">
                運用開始前の設定チェックリスト（管理者向け）
              </h2>
              <p className="text-xs text-[color:var(--moss)] mt-0.5">
                ご利用前に以下の項目を確認すると、部員のGoogleログインと招待運用をすぐ開始できます。
              </p>
            </div>
          </div>
          {isDemoMode && (
            <span className="text-xs font-mono text-[color:var(--warn)] whitespace-nowrap">
              現在デモモードで表示中
            </span>
          )}
        </div>

        <div className="grid md:grid-cols-3 gap-3 text-xs">
          <div className="oa-surface-soft p-3.5 space-y-2">
            <div className="font-bold text-[color:var(--ink)] flex items-center justify-between gap-2">
              <span>1. 承認済みドメイン設定</span>
              <span className="text-[color:var(--warn)] font-mono">要確認</span>
            </div>
            <p className="text-[color:var(--moss)] leading-relaxed">
              Firebase Console → Authentication → Settings → 「承認済みドメイン」に{' '}
              <code className="font-mono text-[color:var(--ink)]">1attend.max7.work</code>{' '}
              が登録されているか確認してください（未登録だと本番ドメインでのGoogleログインが拒否されます）。
            </p>
            <button
              type="button"
              onClick={() => void handleCopy('1attend.max7.work', 'setup-domain')}
              className="oa-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] whitespace-nowrap"
            >
              {copiedKey === 'setup-domain' ? (
                <>
                  <Check className="w-3 h-3 text-[color:var(--leaf)]" aria-hidden="true" />
                  ドメインをコピー済
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" aria-hidden="true" />
                  1attend.max7.work をコピー
                </>
              )}
            </button>
          </div>

          <div className="oa-surface-soft p-3.5 space-y-2">
            <div className="font-bold text-[color:var(--ink)] flex items-center justify-between gap-2">
              <span>2. 自動メール送信（任意）</span>
              <span
                className={
                  emailConfigured
                    ? 'text-[color:var(--leaf)] font-mono'
                    : 'text-[color:var(--warn)] font-mono'
                }
              >
                {emailConfigured ? '設定済' : '未設定'}
              </span>
            </div>
            <p className="text-[color:var(--moss)] leading-relaxed">
              {emailConfigured
                ? 'メール自動送信が有効です。個別招待の発行と同時に招待コード付きメールが届きます。'
                : 'サーバー環境変数に RESEND_API_KEY（または SMTP_HOST / SMTP_USER / SMTP_PASS）を設定すると招待メールが自動送信されます。未設定のままでも招待QR・URLですぐ参加できます。'}
            </p>
          </div>

          <div className="oa-surface-soft p-3.5 space-y-2">
            <div className="font-bold text-[color:var(--ink)] flex items-center justify-between gap-2">
              <span>3. QR読み取りと手動フォールバック</span>
              <span className="text-[color:var(--leaf)] font-mono">利用可</span>
            </div>
            <p className="text-[color:var(--moss)] leading-relaxed">
              iPhone等ではカメラ許可を「許可」にしてスキャンしてください。カメラが使えない端末がある場合でも、URL・コード手入力または上のメンバー行「⋯」→「出席」ですぐ記録できます。
            </p>
          </div>
        </div>
      </section>

      {/* 3. Group Invitation QR Code Section */}
      <section
        aria-label="招待用QRコード"
        className="oa-surface p-6 space-y-5"
        data-testid="group-join-qr-section"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <QrCode className="w-5 h-5 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[color:var(--ink)]">
                招待用QRコードで部員を追加
              </h2>
              <p className="text-xs text-[color:var(--moss)] mt-0.5">
                練習会場でこのQRコードをメンバーがスキャン（または招待リンクを開く）するだけで安全にクラスへ参加できます。
              </p>
            </div>
          </div>

          {groupJoinToken && (
            <button
              type="button"
              onClick={() => setShowLargeJoinQr(true)}
              className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              大画面で表示
            </button>
          )}
        </div>

        {joinQrError && (
          <div role="alert" className="oa-banner-error p-3 text-xs">
            {joinQrError}
          </div>
        )}
        {joinQrNotice && (
          <div role="status" className="oa-banner-ok p-3 text-xs">
            {joinQrNotice}
          </div>
        )}

        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* QR Canvas Preview */}
          <div className="lg:col-span-4 flex flex-col items-center justify-center">
            {groupJoinToken ? (
              <div className="flex flex-col items-center space-y-2.5">
                <div className={groupJoinToken.enabled ? '' : 'opacity-40'}>
                  <QrCodeDisplay
                    value={joinUrl}
                    size={196}
                    label={`${activeGroup.name} の招待用QRコード`}
                  />
                </div>
                <div className="text-xs font-mono tabular-nums text-[color:var(--moss)] text-center">
                  トークン:{' '}
                  <strong className="text-[color:var(--ink)]" data-testid="group-join-token">
                    {groupJoinToken.joinToken}
                  </strong>
                </div>
              </div>
            ) : (
              <div className="w-48 aspect-square oa-surface-soft border-dashed flex flex-col items-center justify-center p-4 text-center space-y-2">
                <QrCode className="w-8 h-8 text-[color:var(--leaf)] opacity-70" aria-hidden="true" />
                <span className="text-xs text-[color:var(--moss)]">
                  招待用QRコードはまだ発行されていません
                </span>
              </div>
            )}
          </div>

          {/* Security Controls & Domain Restriction */}
          <div className="lg:col-span-8 space-y-4">
            {groupJoinToken && (
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                <span
                  className={
                    groupJoinToken.enabled
                      ? 'font-semibold text-[color:var(--leaf)]'
                      : 'font-semibold text-[color:var(--warn)]'
                  }
                >
                  {groupJoinToken.enabled ? '参加受付中' : '一時停止中'}
                </span>
                <span aria-hidden="true" className="opacity-30">
                  ·
                </span>
                <span className="text-[color:var(--moss)]">
                  有効期限: {formatTimestampJa(groupJoinToken.expiresAtMs)}
                </span>
                <span aria-hidden="true" className="opacity-30">
                  ·
                </span>
                <span className="text-[color:var(--moss)]">
                  {groupJoinToken.allowedDomain
                    ? `@${groupJoinToken.allowedDomain} 限定`
                    : '全Googleアカウント許可'}
                </span>
              </div>
            )}

            <div>
              <label
                htmlFor="join-qr-domain"
                className="block text-xs font-medium text-[color:var(--moss)] mb-1"
              >
                許可するGoogleメールドメイン制限（推奨・空欄なら制限なし）
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="join-qr-domain"
                  type="text"
                  value={allowedDomainInput}
                  onChange={(e) => setAllowedDomainInput(e.target.value)}
                  placeholder="例: example.com"
                  className="flex-1 min-w-[200px] px-3.5 py-2 text-sm"
                />
                {groupJoinToken && (
                  <button
                    type="button"
                    disabled={joinQrBusy}
                    onClick={() => void handleSaveJoinQrSettings(groupJoinToken.enabled)}
                    className="oa-btn-secondary px-3.5 py-2 text-xs whitespace-nowrap"
                  >
                    ドメイン設定を保存
                  </button>
                )}
              </div>
              <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_60%,transparent)] mt-1">
                組織・学校ドメイン（例: example.com）を指定すると、外部アカウントがQRを読み取っても参加を拒否できます。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={joinQrBusy}
                onClick={() => void handleIssueOrRotateJoinQr()}
                className="oa-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                {groupJoinToken ? '招待QRを再発行（旧QR無効化）' : '招待用QRを発行'}
              </button>

              {groupJoinToken && (
                <>
                  <button
                    type="button"
                    disabled={joinQrBusy}
                    onClick={() =>
                      void handleSaveJoinQrSettings(!groupJoinToken.enabled)
                    }
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap"
                  >
                    {groupJoinToken.enabled ? (
                      <>
                        <PauseCircle className="w-3.5 h-3.5 text-[color:var(--warn)]" aria-hidden="true" />
                        一時停止する
                      </>
                    ) : (
                      <>
                        <PlayCircle className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                        受付を再開する
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCopy(joinUrl, 'join-url')}
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'join-url' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                        招待URLをコピー済
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        招待URLをコピー
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDownloadJoinQrPng()}
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    QR画像を保存
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 4. Email Invitation Section */}
      <section className="oa-surface p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <UserPlus className="w-5 h-5 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[color:var(--ink)]">メールアドレスで個別招待・自動送信</h2>
              <p className="text-xs text-[color:var(--moss)] mt-0.5">
                招待発行と同時に招待メールを自動送信します。また、本人のGoogleログイン後のアプリ内通知や個別招待QRコードからも参加できます。
              </p>
            </div>
          </div>
          <span className="text-xs font-mono text-[color:var(--moss)] whitespace-nowrap">
            {emailConfigured ? '自動メール送信: 有効' : '自動メール送信: SMTP/Resend未設定'}
          </span>
        </div>

        {inviteError && (
          <div role="alert" className="oa-banner-error p-3 text-sm">
            {inviteError}
          </div>
        )}

        <form onSubmit={handleInviteSubmit} className="grid sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-5">
            <label htmlFor="invite-email" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              メンバーのGoogleメールアドレス
            </label>
            <input
              id="invite-email"
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="member@example.com"
              className="w-full px-3.5 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-4">
            <label htmlFor="invite-label" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              学年・パート等（任意）
            </label>
            <input
              id="invite-label"
              type="text"
              maxLength={60}
              value={inviteLabel}
              onChange={(e) => setInviteLabel(e.target.value)}
              placeholder="例: 1年・ホルン"
              className="w-full px-3.5 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={inviting}
              className="oa-btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm whitespace-nowrap"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              {inviting ? '送信中...' : '招待を発行・メール送信'}
            </button>
          </div>
        </form>

        {createdInvite && (
          <div
            className="oa-surface-soft p-4 space-y-4"
            data-testid="invite-created-box"
          >
            {createdInvite.emailDelivery.delivered ? (
              <div
                role="status"
                data-testid="auto-email-success"
                className="oa-banner-ok p-3 text-xs font-medium"
              >
                自動メール送信完了:{' '}
                {createdInvite.emailDelivery.message ||
                  `${createdInvite.email} 宛てに招待メールを送信しました。`}
              </div>
            ) : (
              <div
                role="status"
                data-testid="auto-email-fallback"
                className="oa-banner-warn p-3 text-xs"
              >
                招待データと個別招待QRを作成しました（アプリ内通知に表示済み）。外部メールサーバー（
                <code>RESEND_API_KEY</code> または <code>SMTP_HOST</code>
                ）が未設定のため自動メール送信はスキップされました。下のQRコードを見せるかメールアプリから通知できます。
              </div>
            )}

            <div className="flex flex-wrap items-center gap-5">
              <QrCodeDisplay
                value={buildInviteShareLink(
                  window.location.origin,
                  createdInvite.inviteId,
                  createdInvite.inviteCode,
                )}
                size={132}
                label={`${createdInvite.email} 宛ての個別招待QRコード`}
              />

              <div className="flex-1 min-w-[220px] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-[color:var(--ink)]">
                    {createdInvite.email} 宛ての招待
                  </div>
                  <div className="text-xs font-mono text-[color:var(--moss)]">
                    認証コード: <strong className="text-[color:var(--ink)] text-sm">{createdInvite.inviteCode}</strong>
                  </div>
                </div>
                <p className="text-xs text-[color:var(--moss)]">
                  相手が左の個別招待QRを読み取るか、アプリに同じGoogleアカウントでログインして認証コードを入力するとメンバーに追加されます。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={buildMailtoHref(
                      createdInvite.email,
                      createdInvite.inviteId,
                      createdInvite.inviteCode,
                    )}
                    className="oa-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                    メールアプリで開く
                  </a>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        buildInviteShareLink(
                          window.location.origin,
                          createdInvite.inviteId,
                          createdInvite.inviteCode,
                        ),
                        'link',
                      )
                    }
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    {copiedKey === 'link' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                        招待リンクをコピー済
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        招待リンクをコピー
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(createdInvite.inviteCode, 'code')}
                    className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    {copiedKey === 'code' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                        コードをコピー済
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        認証コードをコピー
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Pending Invites Table */}
        {pendingInvites.length > 0 && (
          <div className="pt-3 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] space-y-2">
            <h3 className="text-xs font-semibold text-[color:var(--moss)]">
              認証待ちの招待（{pendingInvites.length}件）
            </h3>
            {resendFeedback && (
              <div
                role="status"
                className={`p-2.5 text-xs ${
                  resendFeedback.result.delivered ? 'oa-banner-ok' : 'oa-banner-warn'
                }`}
              >
                {resendFeedback.result.delivered
                  ? resendFeedback.result.message || '招待メールを再送信しました。'
                  : resendFeedback.result.error ||
                    '外部メールサーバー（RESEND_API_KEY / SMTP）が未設定のため、自動メール再送信はスキップされました。招待QRまたはメールアプリをご利用ください。'}
              </div>
            )}
            <div className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)]">
              {pendingInvites.map((inv) => (
                <div
                  key={inv.inviteId}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[color:var(--ink)] truncate">{inv.email}</div>
                    <div className="text-xs text-[color:var(--moss)] font-mono tabular-nums">
                      {inv.label ? `${inv.label} · ` : ''}
                      コード {inv.inviteCode ?? '------'} · 発行 {formatTimestampJa(inv.createdAtMs)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {inv.inviteCode && (
                      <>
                        <button
                          type="button"
                          onClick={() => setQrModalInvite(inv)}
                          className="oa-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <QrCode className="w-3.5 h-3.5 text-[color:var(--leaf)]" aria-hidden="true" />
                          招待QR
                        </button>
                        <button
                          type="button"
                          disabled={resendingInviteId === inv.inviteId}
                          onClick={() => void handleResendEmail(inv)}
                          className="oa-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Send className="w-3 h-3" aria-hidden="true" />
                          {resendingInviteId === inv.inviteId ? '送信中...' : 'メール再送'}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => revokeInvite(inv.inviteId)}
                      aria-label={`${inv.email} への招待を取り消す`}
                      className="oa-btn-danger px-2.5 py-1.5 text-xs whitespace-nowrap"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 5. Permission edit / add section (true owner only) */}
      {isOwner ? (
      <section className="oa-surface p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <ArrowRightLeft className="w-5 h-5 text-[color:var(--warn)]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold text-[color:var(--ink)]">グループの権限の編集・追加</h2>
            <p className="text-xs text-[color:var(--moss)]">
              親アカウント権限の譲渡、または親と同等の管理ができる副親アカウントの追加・解除を行います。副親は譲渡・副親管理・親アカウントの削除はできません。
            </p>
          </div>
        </div>

        <div className="max-w-xs">
          <label htmlFor="permission-operation" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
            操作
          </label>
          <select
            id="permission-operation"
            value={permissionOperation}
            onChange={(e) => {
              setPermissionOperation(e.target.value as 'transfer' | 'add_sub_owner');
              setTargetTransferUid('');
              setConfirmGroupName('');
              setTransferError(null);
              setTransferSuccess(null);
            }}
            className="w-full px-3.5 py-2 text-sm"
          >
            <option value="transfer">親アカウント権限を譲渡</option>
            <option value="add_sub_owner">副親アカウントとして追加</option>
          </select>
        </div>

        {permissionOperation === 'transfer' ? (
          <div className="oa-banner-warn p-3.5 flex items-start gap-2.5 text-xs">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[color:var(--warn)]" aria-hidden="true" />
            <span>
              譲渡を実行すると、あなたのアカウントは一般メンバーに変更され、管理機能へアクセスできなくなります。実行は取り消せません（新しい親アカウントからのみ再譲渡できます）。譲渡先が副親の場合は副親から外れます。
            </span>
          </div>
        ) : (
          <div className="oa-banner-warn p-3.5 flex items-start gap-2.5 text-xs">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[color:var(--warn)]" aria-hidden="true" />
            <span>
              副親アカウントはメンバー管理・招待、QRセッション開始/終了、記録閲覧・CSV、手動出席ができます。親権限の譲渡、副親の追加・解除、親アカウントの削除はできません。解除はいつでもできます。
            </span>
          </div>
        )}

        {transferError && (
          <div role="alert" className="oa-banner-error p-3 text-sm">
            {transferError}
          </div>
        )}
        {transferSuccess && (
          <div role="status" className="oa-banner-ok p-3 text-sm">
            {transferSuccess}
          </div>
        )}

        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-[color:var(--moss)]">
            現在の副親アカウント（{subOwners.length}名）
          </h3>
          {subOwners.length === 0 ? (
            <p className="text-xs text-[color:var(--moss)]">副親アカウントはいません。</p>
          ) : (
            <ul className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)]">
              {subOwners.map((m) => (
                <li key={m.uid} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <MemberAvatar member={m} />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[color:var(--ink)]">
                        {m.displayName}
                        <span className="ml-2 text-xs font-semibold text-[color:var(--warn)]">副親</span>
                      </div>
                      <div className="text-xs font-mono text-[color:var(--moss)]">{m.email}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={removingSubOwnerUid === m.uid}
                    onClick={() => void handleRemoveSubOwner(m)}
                    className="oa-btn-secondary px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    {removingSubOwnerUid === m.uid ? '解除中...' : '副親を外す'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {(permissionOperation === 'transfer' ? transferableMembers : subOwnerCandidates).length === 0 ? (
          <p className="text-xs text-[color:var(--moss)]">
            {permissionOperation === 'transfer'
              ? '譲渡先となる他の参加メンバーがいません。先にメンバーを招待してください。'
              : '副親にできるメンバーがいません。先にメンバーを招待してください。'}
          </p>
        ) : (
          <form onSubmit={handlePermissionOperation} className="grid sm:grid-cols-12 gap-3 items-end">
            <div className={permissionOperation === 'transfer' ? 'sm:col-span-5' : 'sm:col-span-8'}>
              <label htmlFor="transfer-target" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                {permissionOperation === 'transfer' ? '新しい親アカウント（譲渡先）' : '副親にするメンバー'}
              </label>
              <select
                id="transfer-target"
                value={targetTransferUid}
                onChange={(e) => setTargetTransferUid(e.target.value)}
                className="w-full px-3.5 py-2 text-sm"
              >
                <option value="">メンバーを選択してください</option>
                {(permissionOperation === 'transfer' ? transferableMembers : subOwnerCandidates).map((m) => (
                  <option key={m.uid} value={m.uid}>
                    {m.displayName}（{m.email}）{m.role === 'sub_owner' ? '・副親' : ''}
                  </option>
                ))}
              </select>
            </div>
            {permissionOperation === 'transfer' && (
              <div className="sm:col-span-4">
                <label htmlFor="transfer-confirm" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                  確認入力: 「{activeGroup.name}」と入力
                </label>
                <input
                  id="transfer-confirm"
                  type="text"
                  value={confirmGroupName}
                  onChange={(e) => setConfirmGroupName(e.target.value)}
                  placeholder={activeGroup.name}
                  className="w-full px-3.5 py-2 text-sm"
                />
              </div>
            )}
            <div className={permissionOperation === 'transfer' ? 'sm:col-span-3' : 'sm:col-span-4'}>
              <button
                type="submit"
                disabled={transferring}
                className={`${permissionOperation === 'transfer' ? 'oa-btn-danger' : 'oa-btn-primary'} w-full px-4 py-2 text-sm whitespace-nowrap`}
              >
                {transferring
                  ? permissionOperation === 'transfer'
                    ? '譲渡中...'
                    : '追加中...'
                  : permissionOperation === 'transfer'
                    ? '親権限を譲渡する'
                    : '副親として追加する'}
              </button>
            </div>
          </form>
        )}
      </section>
      ) : (
        <section className="oa-surface p-6 text-sm text-[color:var(--moss)]">
          あなたは副親アカウントです。親権限の譲渡と副親の追加・解除は親アカウントのみ行えます。
        </section>
      )}

      {/* Portal Horizontal 3-Dot Action Menu */}
      {openMenu &&
        activeMenuMember &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuPopoverRef}
            role="menu"
            aria-label={`${activeMenuMember.displayName} の操作メニュー`}
            style={{
              position: 'fixed',
              right: `${openMenu.right}px`,
              ...(openMenu.openUpward
                ? { bottom: `${window.innerHeight - openMenu.top}px` }
                : { top: `${openMenu.top}px` }),
              zIndex: 60,
            }}
            className="w-52 oa-surface bg-white/98 shadow-lg py-1.5 border border-[color:color-mix(in_srgb,var(--ink)_14%,transparent)]"
          >
            {/* Top group (2 rows): 出席 / 出席を取り消し */}
            <div className="py-0.5">
              <button
                type="button"
                role="menuitem"
                data-action="mark-present"
                onClick={() => void handleMarkPresent(activeMenuMember)}
                className="w-full px-3.5 py-2 text-left text-xs font-medium text-[color:var(--ink)] hover:bg-[color:color-mix(in_srgb,var(--leaf)_10%,white)] flex items-center gap-2 transition-colors"
              >
                <CheckCircle2 className="w-4 h-4 text-[color:var(--leaf)] shrink-0" aria-hidden="true" />
                <span>出席</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-action="cancel-attendance"
                disabled={!activeMenuAttended}
                aria-disabled={!activeMenuAttended}
                onClick={() => void handleCancelAttendance(activeMenuMember)}
                className={`w-full px-3.5 py-2 text-left text-xs font-medium flex items-center gap-2 transition-colors ${
                  activeMenuAttended
                    ? 'text-[color:var(--ink)] hover:bg-[color:color-mix(in_srgb,var(--warn)_12%,white)]'
                    : 'text-[color:color-mix(in_srgb,var(--ink)_35%,transparent)] opacity-50 cursor-not-allowed'
                }`}
              >
                <RotateCcw
                  className={`w-4 h-4 shrink-0 ${
                    activeMenuAttended ? 'text-[color:var(--warn)]' : ''
                  }`}
                  aria-hidden="true"
                />
                <span>出席を取り消し</span>
              </button>
            </div>

            {/* Bottom action: 削除 */}
            <div className="mt-1 pt-1 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]">
              <button
                type="button"
                role="menuitem"
                data-action="remove-member"
                disabled={activeMenuIsOwner}
                aria-disabled={activeMenuIsOwner}
                onClick={() => {
                  setOpenMenu(null);
                  if (!activeMenuIsOwner) {
                    setConfirmDeleteMember(activeMenuMember);
                  }
                }}
                className={`w-full px-3.5 py-2 text-left text-xs font-medium flex items-center gap-2 transition-colors ${
                  activeMenuIsOwner
                    ? 'text-[color:color-mix(in_srgb,var(--ink)_35%,transparent)] opacity-50 cursor-not-allowed'
                    : 'text-[color:var(--error)] hover:bg-[color:color-mix(in_srgb,var(--error)_10%,white)]'
                }`}
              >
                <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{activeMenuIsOwner ? '削除（親アカウント不可）' : '削除'}</span>
              </button>
            </div>
          </div>,
          document.body,
        )}

      {/* Delete Member Confirmation Modal */}
      <AnimatePresence>
        {confirmDeleteMember && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 bg-[#0d1b1b]/50 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="confirm-delete-member-title"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-md w-full p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className="w-5 h-5 text-[color:var(--error)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <h2
                      id="confirm-delete-member-title"
                      className="text-base font-bold text-[color:var(--ink)]"
                    >
                      メンバーを削除しますか？
                    </h2>
                    <p className="text-xs text-[color:var(--moss)] mt-1 leading-relaxed">
                      「{confirmDeleteMember.displayName}」をグループ「{activeGroup.name}」から削除します。削除後は出席QRコードのスキャンができなくなります。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="閉じる"
                  disabled={deletingMember}
                  onClick={() => setConfirmDeleteMember(null)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <div className="oa-surface-soft p-3 flex items-center gap-3">
                <MemberAvatar member={confirmDeleteMember} />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[color:var(--ink)] truncate">
                    {confirmDeleteMember.displayName}
                  </div>
                  <div className="text-xs font-mono text-[color:var(--moss)] truncate">
                    {confirmDeleteMember.email}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={deletingMember}
                  onClick={() => setConfirmDeleteMember(null)}
                  className="oa-btn-secondary px-4 py-2 text-xs whitespace-nowrap"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  disabled={deletingMember}
                  onClick={() => void handleConfirmDeleteMember()}
                  className="oa-btn-danger px-4 py-2 text-xs whitespace-nowrap"
                >
                  {deletingMember ? '削除中...' : '削除する'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Large Group Join QR Modal */}
      <AnimatePresence>
        {showLargeJoinQr && groupJoinToken && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 bg-[#0d1b1b]/50 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="large-join-qr-title"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-md w-full p-6 flex flex-col items-center text-center space-y-4"
            >
              <div className="w-full flex items-center justify-between gap-3">
                <h2 id="large-join-qr-title" className="text-base font-bold text-[color:var(--ink)] truncate">
                  {activeGroup.name} · 招待用QRコード
                </h2>
                <button
                  type="button"
                  aria-label="閉じる"
                  onClick={() => setShowLargeJoinQr(false)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <QrCodeDisplay
                value={joinUrl}
                size={260}
                label={`${activeGroup.name} の大画面招待QRコード`}
              />
              <div className="text-xs text-[color:var(--moss)] space-y-1">
                <p>
                  メンバーがホーム画面の「QRを読み取る」またはスマホカメラからスキャンしてグループに参加できます。
                </p>
                <p className="font-mono">
                  招待トークン: <strong className="text-[color:var(--ink)]">{groupJoinToken.joinToken}</strong>
                  {groupJoinToken.allowedDomain
                    ? ` · @${groupJoinToken.allowedDomain} 限定`
                    : ''}
                </p>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Individual Invite QR Modal */}
      <AnimatePresence>
        {qrModalInvite && qrModalInvite.inviteCode && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 bg-[#0d1b1b]/50 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="individual-invite-qr-title"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-sm w-full p-6 flex flex-col items-center text-center space-y-4"
            >
              <div className="w-full flex items-center justify-between gap-3">
                <h2 id="individual-invite-qr-title" className="text-sm font-bold text-[color:var(--ink)] truncate">
                  {qrModalInvite.email} 宛ての招待QR
                </h2>
                <button
                  type="button"
                  aria-label="閉じる"
                  onClick={() => setQrModalInvite(null)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <QrCodeDisplay
                value={buildInviteShareLink(
                  window.location.origin,
                  qrModalInvite.inviteId,
                  qrModalInvite.inviteCode,
                )}
                size={220}
                label={`${qrModalInvite.email} 宛ての個別招待QRコード`}
              />
              <div className="text-xs text-[color:var(--moss)] space-y-1">
                <p>対象Googleアカウント（{qrModalInvite.email}）で読み取ると自動認証されます。</p>
                <p className="font-mono text-[color:var(--ink)]">
                  認証コード: <strong>{qrModalInvite.inviteCode}</strong>
                </p>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
