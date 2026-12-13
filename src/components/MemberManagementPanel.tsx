import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  Copy,
  Download,
  Mail,
  Maximize2,
  PauseCircle,
  PlayCircle,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import { EmailDeliveryResult, GroupInvite } from '../types/attendance';
import {
  buildInviteShareLink,
  calculateMemberStats,
  encodeJoinQrLink,
  formatAppError,
  formatTimestampJa,
} from '../utils/attendanceLogic';
import { generateQrPngDataUrl, QrCodeDisplay } from './QrCodeCanvas';

export function MemberManagementPanel() {
  const {
    user,
    emailConfigured,
    activeGroup,
    isOwner,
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
  } = useClub();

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

  // Ownership transfer state
  const [targetTransferUid, setTargetTransferUid] = useState('');
  const [confirmGroupName, setConfirmGroupName] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferSuccess, setTransferSuccess] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);

  const memberSummaries = useMemo(
    () => calculateMemberStats(members, sessions, records),
    [members, sessions, records],
  );
  const summaryMap = useMemo(
    () => new Map(memberSummaries.map((s) => [s.uid, s])),
    [memberSummaries],
  );

  const transferableMembers = useMemo(
    () => members.filter((m) => m.uid !== user?.uid),
    [members, user],
  );

  if (!isOwner || !activeGroup) {
    return (
      <div className="oa-surface p-6 text-sm text-[color:var(--moss)]">
        メンバー管理・招待・権限譲渡はグループの親アカウントのみ利用できます。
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
      setInviteError('招待する生徒のメールアドレスを入力してください。');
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

  const handleRemoveMember = async (uid: string) => {
    setActionError(null);
    try {
      await removeMember(uid);
    } catch (err) {
      setActionError(formatAppError(err, '削除に失敗しました。'));
    }
  };

  const handleTransferOwnership = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    setTransferSuccess(false);
    if (!targetTransferUid) {
      setTransferError('譲渡先のメンバーを選択してください。');
      return;
    }
    if (confirmGroupName.trim() !== activeGroup.name) {
      setTransferError(`確認のためグループ名「${activeGroup.name}」を正確に入力してください。`);
      return;
    }
    setTransferring(true);
    try {
      await transferOwnership(targetTransferUid);
      setTransferSuccess(true);
      setConfirmGroupName('');
      setTargetTransferUid('');
    } catch (err) {
      setTransferError(formatAppError(err, '権限譲渡に失敗しました。'));
    } finally {
      setTransferring(false);
    }
  };

  const pendingInvites = groupInvites.filter((i) => i.status === 'pending');

  return (
    <div className="space-y-6">
      {/* 1. Group Invitation QR Code Section */}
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
                練習会場でこのQRコードを生徒がスキャン（または招待リンクを開く）するだけで安全にクラスへ参加できます。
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

      {/* 2. Email Invitation Section */}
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
              生徒のGoogleメールアドレス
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
                  生徒が左の個別招待QRを読み取るか、アプリに同じGoogleアカウントでログインして認証コードを入力するとメンバーに追加されます。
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

      {/* 3. Active Members Table */}
      <section className="oa-surface p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-[color:var(--ink)]">
              参加メンバー一覧（{members.length}名）
            </h2>
            <p className="text-xs text-[color:var(--moss)]">
              出席率のリアルタイム確認と、メンバーの削除を行えます。
            </p>
          </div>
        </div>

        {actionError && (
          <div role="alert" className="oa-banner-error p-3 text-sm">
            {actionError}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[color:color-mix(in_srgb,var(--ink)_12%,transparent)] text-xs text-[color:var(--moss)]">
                <th className="py-2.5 pr-4 font-medium">氏名</th>
                <th className="py-2.5 pr-4 font-medium">メールアドレス</th>
                <th className="py-2.5 pr-4 font-medium">区分</th>
                <th className="py-2.5 pr-4 font-medium text-right">出席率</th>
                <th className="py-2.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] text-sm">
              {members.map((m) => {
                const stat = summaryMap.get(m.uid);
                return (
                  <tr key={m.uid} className="hover:bg-white/60">
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <div className="font-medium text-[color:var(--ink)]">{m.displayName}</div>
                      {m.label && <div className="text-xs text-[color:var(--moss)]">{m.label}</div>}
                    </td>
                    <td className="py-3 pr-4 text-xs font-mono text-[color:var(--moss)] whitespace-nowrap">
                      {m.email}
                    </td>
                    <td className="py-3 pr-4 text-xs whitespace-nowrap">
                      {m.role === 'owner' ? (
                        <span className="font-semibold text-[color:var(--leaf)]">親アカウント</span>
                      ) : (
                        <span className="text-[color:var(--moss)]">メンバー</span>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-[color:var(--ink)]">
                        {stat?.attendanceRate ?? 0}%
                      </span>
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      {m.role === 'owner' ? (
                        <span className="text-xs text-[color:color-mix(in_srgb,var(--ink)_45%,transparent)]">管理者</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(m.uid)}
                          aria-label={`${m.displayName} をグループから削除`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[color:var(--error)] hover:bg-[color:color-mix(in_srgb,var(--error)_10%,white)] rounded-md transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          削除
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Ownership Transfer Section (Owner Only) */}
      <section className="oa-surface p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <ArrowRightLeft className="w-5 h-5 text-[color:var(--warn)]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold text-[color:var(--ink)]">グループの親アカウント権限を譲渡</h2>
            <p className="text-xs text-[color:var(--moss)]">
              顧問の異動や部長の交代時に、別の認証済みメンバーへ親アカウント権限（メンバー管理・QR配信・CSV出力・削除権限）を引き継ぎます。
            </p>
          </div>
        </div>

        <div className="oa-banner-warn p-3.5 flex items-start gap-2.5 text-xs">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[color:var(--warn)]" aria-hidden="true" />
          <span>
            譲渡を実行すると、あなたのアカウントは一般メンバーに変更され、管理機能へアクセスできなくなります。実行は取り消せません（新しい親アカウントからのみ再譲渡できます）。
          </span>
        </div>

        {transferError && (
          <div role="alert" className="oa-banner-error p-3 text-sm">
            {transferError}
          </div>
        )}
        {transferSuccess && (
          <div role="status" className="oa-banner-ok p-3 text-sm">
            親アカウント権限を譲渡しました。
          </div>
        )}

        {transferableMembers.length === 0 ? (
          <p className="text-xs text-[color:var(--moss)]">
            譲渡先となる他の参加メンバーがいません。先に部員または新しい管理者を招待してください。
          </p>
        ) : (
          <form onSubmit={handleTransferOwnership} className="grid sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-5">
              <label htmlFor="transfer-target" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                新しい親アカウント（譲渡先）
              </label>
              <select
                id="transfer-target"
                value={targetTransferUid}
                onChange={(e) => setTargetTransferUid(e.target.value)}
                className="w-full px-3.5 py-2 text-sm"
              >
                <option value="">メンバーを選択してください</option>
                {transferableMembers.map((m) => (
                  <option key={m.uid} value={m.uid}>
                    {m.displayName}（{m.email}）
                  </option>
                ))}
              </select>
            </div>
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
            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={transferring}
                className="oa-btn-danger w-full px-4 py-2 text-sm whitespace-nowrap"
              >
                {transferring ? '譲渡中...' : '親権限を譲渡する'}
              </button>
            </div>
          </form>
        )}
      </section>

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
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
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
                  生徒がホーム画面の「QRを読み取る」またはスマホカメラからスキャンしてグループに参加できます。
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
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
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
