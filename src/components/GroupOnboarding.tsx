import React, { useEffect, useState } from 'react';
import { ArrowRight, KeyRound, Mail, PlusCircle } from 'lucide-react';
import { useClub } from '../context/ClubContext';
import { GroupInvite } from '../types/attendance';

export function GroupOnboarding() {
  const {
    user,
    myPendingInvites,
    createGroup,
    acceptInvite,
    deepLinkInvite,
    clearDeepLinkInvite,
  } = useClub();

  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [inviteCodes, setInviteCodes] = useState<Record<string, string>>({});
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  useEffect(() => {
    if (deepLinkInvite?.inviteId && deepLinkInvite.code) {
      setInviteCodes((prev) => ({
        ...prev,
        [deepLinkInvite.inviteId]: deepLinkInvite.code,
      }));
    }
  }, [deepLinkInvite]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!groupName.trim()) {
      setCreateError('グループ名を入力してください。');
      return;
    }
    setCreating(true);
    try {
      await createGroup(groupName, groupDesc);
      setGroupName('');
      setGroupDesc('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'グループの作成に失敗しました。');
    } finally {
      setCreating(false);
    }
  };

  const handleAccept = async (inv: GroupInvite) => {
    setInviteError(null);
    const code = inviteCodes[inv.inviteId] ?? '';
    if (!code.trim()) {
      setInviteError('メールに記載された認証コードを入力してください。');
      return;
    }
    setAcceptingId(inv.inviteId);
    try {
      await acceptInvite(inv, code);
      clearDeepLinkInvite();
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : '招待の認証に失敗しました。');
    } finally {
      setAcceptingId(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-6 py-10 space-y-8">
      <div>
        <h1 className="text-2xl font-display font-semibold text-[color:var(--ink)]">
          グループの選択・作成
        </h1>
        <p className="text-sm text-[color:var(--moss)] opacity-85 mt-1">
          {user?.displayName}（{user?.email}）としてログイン中
        </p>
      </div>

      {/* Pending Email Invitations Section */}
      <section className="oa-surface p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <Mail className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
          <h2 className="text-base font-bold text-[color:var(--ink)]">
            あなた宛ての招待通知（{myPendingInvites.length}件）
          </h2>
        </div>

        {inviteError && (
          <div role="alert" className="oa-banner-error p-3 text-sm">
            {inviteError}
          </div>
        )}

        {myPendingInvites.length === 0 ? (
          <p className="text-sm text-[color:var(--moss)] opacity-80">
            現在、このメールアドレス宛ての未認証の招待はありません。先生またはグループの親アカウントに招待を依頼するか、下のフォームから新しいグループを作成してください。
          </p>
        ) : (
          <div className="divide-y divide-[color:var(--ink)]/10">
            {myPendingInvites.map((inv) => (
              <div key={inv.inviteId} className="py-4 first:pt-0 last:pb-0 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-[color:var(--ink)]">{inv.groupName}</div>
                    <div className="text-xs text-[color:var(--moss)] opacity-80 mt-0.5">
                      招待元: {inv.invitedByEmail}
                      {inv.label ? ` · 割り当て: ${inv.label}` : ''}
                    </div>
                  </div>
                  <span className="text-xs font-medium text-[color:var(--warn)]">メール認証待ち</span>
                </div>

                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex-1 min-w-[200px]">
                    <label
                      htmlFor={`invite-code-${inv.inviteId}`}
                      className="block text-xs font-medium text-[color:var(--moss)] mb-1"
                    >
                      招待メールの6桁認証コード
                    </label>
                    <div className="relative">
                      <KeyRound
                        className="w-4 h-4 text-[color:var(--moss)] opacity-60 absolute left-3 top-1/2 -translate-y-1/2"
                        aria-hidden="true"
                      />
                      <input
                        id={`invite-code-${inv.inviteId}`}
                        type="text"
                        value={inviteCodes[inv.inviteId] ?? ''}
                        onChange={(e) =>
                          setInviteCodes((prev) => ({
                            ...prev,
                            [inv.inviteId]: e.target.value.toUpperCase(),
                          }))
                        }
                        placeholder="例: BRASS6"
                        maxLength={16}
                        className="w-full pl-9 pr-3 py-2 text-sm font-mono uppercase"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleAccept(inv)}
                    disabled={acceptingId === inv.inviteId}
                    className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm whitespace-nowrap shrink-0"
                  >
                    <span>{acceptingId === inv.inviteId ? '認証中...' : '認証して参加する'}</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Create New Group Form (Parent Account) */}
      <section className="oa-surface p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <PlusCircle className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
          <h2 className="text-base font-bold text-[color:var(--ink)]">
            新しいグループを作成（親アカウントとして開始）
          </h2>
        </div>
        <p className="text-xs text-[color:var(--moss)] opacity-85">
          部活・サークル・ゼミなどの管理者（親アカウント）としてグループを新規作成します。作成後、部員をメールアドレスで招待できます。
        </p>

        {createError && (
          <div role="alert" className="oa-banner-error p-3 text-sm">
            {createError}
          </div>
        )}

        <form onSubmit={handleCreateGroup} className="space-y-4">
          <div>
            <label htmlFor="new-group-name" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              グループ名（部活名・団体名）
            </label>
            <input
              id="new-group-name"
              type="text"
              required
              maxLength={80}
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="例: バスケットボール部"
              className="w-full px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="new-group-desc" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
              説明・活動概要（任意）
            </label>
            <input
              id="new-group-desc"
              type="text"
              maxLength={240}
              value={groupDesc}
              onChange={(e) => setGroupDesc(e.target.value)}
              placeholder="例: 週5日放課後練習・大会遠征の出欠管理"
              className="w-full px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={creating}
            className="oa-btn-primary px-5 py-2.5 text-sm whitespace-nowrap"
          >
            {creating ? '作成中...' : 'グループを作成する'}
          </button>
        </form>
      </section>
    </div>
  );
}
