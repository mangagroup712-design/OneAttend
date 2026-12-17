import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  KeyRound,
  Loader2,
  Mail,
  Plus,
  QrCode,
  SlidersHorizontal,
  Sparkles,
  StopCircle,
  UserPlus,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import { ClubGroup, GroupInvite } from '../types/attendance';
import {
  encodeQrPayload,
  formatAppError,
  formatTimestampJa,
  parseAnyQrPayload,
} from '../utils/attendanceLogic';
import {
  attachStreamAndPlay,
  createQrBarcodeDetector,
  decodeQrFromVideoFrame,
  formatCameraErrorMessage,
  openCameraStream,
  primeInlineVideoElement,
} from '../utils/qrScanner';
import { StatusIndicator } from './StatusBadge';

interface HomeViewProps {
  onOneTapQr: (groupId: string) => Promise<void>;
  onOpenManage: (groupId: string) => void;
}

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

export function HomeView({ onOneTapQr, onOpenManage }: HomeViewProps) {
  const {
    isDemoMode,
    user,
    groups,
    groupsLoading,
    activeSessionByGroup,
    anyActiveDemoSession,
    records,
    activeGroupId,
    setActiveGroupId,
    isAnyManager,
    myPendingInvites,
    deepLinkInvite,
    clearDeepLinkInvite,
    deepLinkJoinToken,
    clearDeepLinkJoinToken,
    createGroup,
    acceptInvite,
    acceptInviteByIdAndCode,
    joinGroupWithToken,
    checkInWithQr,
  } = useClub();

  // Camera & QR scanner state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const cameraSessionIdRef = useRef<number>(0);
  const processingScanRef = useRef(false);
  const lastIgnoredQrRef = useRef<{ value: string; at: number } | null>(null);
  const autoDeepLinkKeyRef = useRef<string | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraOpening, setCameraOpening] = useState(false);
  const [scanHint, setScanHint] = useState<string | null>(null);
  const [showManualPanel, setShowManualPanel] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [submittingScan, setSubmittingScan] = useState(false);
  const [scanStatusLabel, setScanStatusLabel] = useState<string>('処理中...');
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanSuccess, setScanSuccess] = useState<{
    sessionTitle: string;
    status: 'present' | 'late';
  } | null>(null);
  const [joinedClassBanner, setJoinedClassBanner] = useState<{
    groupId: string;
    groupName: string;
    message: string;
  } | null>(null);
  const [joinedHighlightGroupId, setJoinedHighlightGroupId] = useState<string | null>(null);
  const [joiningDeepLink, setJoiningDeepLink] = useState(false);
  const [deepLinkJoinError, setDeepLinkJoinError] = useState<string | null>(null);

  // Tile action state
  const [launchingGroupId, setLaunchingGroupId] = useState<string | null>(null);
  const [tileError, setTileError] = useState<string | null>(null);

  // Create group modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [createGroupError, setCreateGroupError] = useState<string | null>(null);

  // Student history drawer/modal state
  const [historyGroupId, setHistoryGroupId] = useState<string | null>(null);

  // Pending invite state
  const [inviteCodes, setInviteCodes] = useState<Record<string, string>>({});
  const [acceptingInviteId, setAcceptingInviteId] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    cameraSessionIdRef.current += 1;
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    setScanHint(null);
    setCameraOpening(false);
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  useEffect(() => {
    stopCamera();
    processingScanRef.current = false;
    lastIgnoredQrRef.current = null;
    autoDeepLinkKeyRef.current = null;
    setScanError(null);
    setScanHint(null);
    setScanSuccess(null);
    setJoinedClassBanner(null);
    setJoinedHighlightGroupId(null);
    setDeepLinkJoinError(null);
    setTileError(null);
    setManualInput('');
    setNoteInput('');
    setHistoryGroupId(null);
  }, [user?.uid, stopCamera]);

  useEffect(() => {
    if (!joinedHighlightGroupId) return;
    const timer = window.setTimeout(() => {
      setJoinedHighlightGroupId(null);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [joinedHighlightGroupId]);

  useEffect(() => {
    if (deepLinkInvite?.inviteId && deepLinkInvite.code) {
      setInviteCodes((prev) => ({
        ...prev,
        [deepLinkInvite.inviteId]: deepLinkInvite.code,
      }));
    }
  }, [deepLinkInvite]);

  const markJoinCompleted = useCallback(
    (res: { groupId: string; groupName: string; alreadyMember?: boolean }, viaLabel: string) => {
      const msg = res.alreadyMember
        ? `「${res.groupName}」にはすでに参加済みです。`
        : `「${res.groupName}」に${viaLabel}参加しました！`;
      setJoinedClassBanner({
        groupId: res.groupId,
        groupName: res.groupName,
        message: msg,
      });
      setJoinedHighlightGroupId(res.groupId);
      setActiveGroupId(res.groupId);
    },
    [setActiveGroupId],
  );

  // Auto-join immediately when arriving via invite URL (?joinToken=... or ?invite=...&code=...)
  const executeDeepLinkJoin = useCallback(async () => {
    if (!user) return;
    if (deepLinkJoinToken) {
      setDeepLinkJoinError(null);
      setJoinedClassBanner(null);
      setJoiningDeepLink(true);
      try {
        const res = await joinGroupWithToken(deepLinkJoinToken);
        markJoinCompleted(res, '招待リンクから');
        clearDeepLinkJoinToken();
      } catch (err) {
        setDeepLinkJoinError(
          formatAppError(err, '招待用QRコード・URLからのクラス参加に失敗しました。'),
        );
      } finally {
        setJoiningDeepLink(false);
      }
      return;
    }
    if (deepLinkInvite?.inviteId && deepLinkInvite?.code) {
      setDeepLinkJoinError(null);
      setJoinedClassBanner(null);
      setJoiningDeepLink(true);
      try {
        const res = await acceptInviteByIdAndCode(deepLinkInvite.inviteId, deepLinkInvite.code);
        markJoinCompleted(res, '招待URLの自動認証で');
        clearDeepLinkInvite();
      } catch (err) {
        setDeepLinkJoinError(
          formatAppError(err, '招待URLの認証・クラス参加に失敗しました。'),
        );
      } finally {
        setJoiningDeepLink(false);
      }
    }
  }, [
    user,
    deepLinkJoinToken,
    deepLinkInvite,
    joinGroupWithToken,
    acceptInviteByIdAndCode,
    markJoinCompleted,
    clearDeepLinkJoinToken,
    clearDeepLinkInvite,
  ]);

  useEffect(() => {
    if (!user) return;
    const key = deepLinkJoinToken
      ? `${user.uid}:jt:${deepLinkJoinToken}`
      : deepLinkInvite?.inviteId && deepLinkInvite?.code
        ? `${user.uid}:inv:${deepLinkInvite.inviteId}:${deepLinkInvite.code}`
        : null;
    if (!key || autoDeepLinkKeyRef.current === key) return;
    autoDeepLinkKeyRef.current = key;
    void executeDeepLinkJoin();
  }, [user, deepLinkJoinToken, deepLinkInvite, executeDeepLinkJoin]);

  const getCurrentPositionOptional = (): Promise<{ lat: number; lng: number } | null> =>
    new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(null);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 4000 },
      );
    });

  const submitParsedQr = async (raw: string, method: 'qr' | 'manual_code') => {
    if (processingScanRef.current) return;
    processingScanRef.current = true;
    setScanError(null);
    setScanSuccess(null);
    setJoinedClassBanner(null);

    const parsed = parseAnyQrPayload(raw);
    if (!parsed) {
      stopCamera();
      processingScanRef.current = false;
      setScanError(
        '有効なQRコードデータではありません。出席QRコードまたは招待用QRコードを読み取ってください。',
      );
      return;
    }

    setScanStatusLabel(
      parsed.kind === 'attendance' ? '出席を記録しています...' : 'クラスに参加しています...',
    );
    setSubmittingScan(true);
    try {
      if (parsed.kind === 'group_join') {
        const res = await joinGroupWithToken(parsed.joinToken);
        markJoinCompleted(res, 'QRコードから即座に');
        setManualInput('');
        stopCamera();
        clearDeepLinkJoinToken();
        return;
      }

      if (parsed.kind === 'invite_accept') {
        const res = await acceptInviteByIdAndCode(parsed.inviteId, parsed.inviteCode);
        markJoinCompleted(res, '招待QRの自動認証で');
        setManualInput('');
        stopCamera();
        clearDeepLinkInvite();
        return;
      }

      const coords = await getCurrentPositionOptional();
      const result = await checkInWithQr(
        {
          groupId: parsed.groupId,
          sessionId: parsed.sessionId,
          token: parsed.token,
        },
        method,
        noteInput,
        coords,
      );
      setScanSuccess(result);
      setManualInput('');
      setNoteInput('');
      stopCamera();
    } catch (err) {
      stopCamera();
      setScanError(formatAppError(err, '読み取り処理に失敗しました。'));
    } finally {
      setSubmittingScan(false);
      processingScanRef.current = false;
    }
  };

  const startCamera = async () => {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    const sessionId = ++cameraSessionIdRef.current;
    setScanError(null);
    setScanHint(null);
    setScanSuccess(null);
    setJoinedClassBanner(null);
    processingScanRef.current = false;
    lastIgnoredQrRef.current = null;
    setCameraOpening(true);

    // Prime the already-mounted <video> synchronously during the tap gesture (required for iOS Safari 1-tap start)
    if (videoRef.current) {
      primeInlineVideoElement(videoRef.current);
    }

    try {
      const stream = await openCameraStream();
      if (cameraSessionIdRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      setCameraActive(true);
      setCameraOpening(false);

      const video = videoRef.current;
      if (video) {
        await attachStreamAndPlay(video, stream);
      }

      if (cameraSessionIdRef.current !== sessionId || !streamRef.current) {
        return;
      }

      const detector = createQrBarcodeDetector();

      const scheduleNext = () => {
        if (!streamRef.current || cameraSessionIdRef.current !== sessionId) return;
        scanTimerRef.current = window.setTimeout(() => {
          void scanOnce();
        }, 110);
      };

      const scanOnce = async () => {
        if (!streamRef.current || cameraSessionIdRef.current !== sessionId) return;
        const activeVideo = videoRef.current;
        const canvas = canvasRef.current;
        if (activeVideo && canvas && !processingScanRef.current) {
          if (activeVideo.paused && activeVideo.srcObject) {
            void activeVideo.play().catch(() => {});
          }
          if (activeVideo.readyState >= 2) {
            const decoded = await decodeQrFromVideoFrame(activeVideo, canvas, detector);
            if (!streamRef.current || cameraSessionIdRef.current !== sessionId) return;
            if (decoded) {
              const parsed = parseAnyQrPayload(decoded);
              if (parsed) {
                setScanHint(null);
                await submitParsedQr(decoded, 'qr');
                return;
              }
              // Non-OneAttend QR detected: notify gently without killing camera
              const now = Date.now();
              const last = lastIgnoredQrRef.current;
              if (!last || last.value !== decoded || now - last.at > 2000) {
                lastIgnoredQrRef.current = { value: decoded, at: now };
                setScanHint('OneAttend以外のQRが映っています。招待QRまたは出席QRをかざしてください。');
              }
            }
          }
        }
        scheduleNext();
      };

      scheduleNext();
    } catch (err) {
      if (cameraSessionIdRef.current !== sessionId) return;
      setCameraOpening(false);
      setCameraActive(false);
      setScanError(formatCameraErrorMessage(err));
      setShowManualPanel(true);
    }
  };

  const handlePasteAndRun = async () => {
    setScanError(null);
    if (!navigator.clipboard?.readText) {
      setScanError('クリップボード読み取りに対応していません。入力欄へ直接貼り付けてください。');
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setScanError('クリップボードにテキストが見つかりませんでした。');
        return;
      }
      setManualInput(text);
      await submitParsedQr(text, 'manual_code');
    } catch {
      setScanError('クリップボードへのアクセスが許可されませんでした。入力欄へ貼り付けて実行してください。');
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) {
      setScanError('QR文字列または招待トークン・招待URLを入力してください。');
      return;
    }
    await submitParsedQr(manualInput, 'manual_code');
  };

  const handleOneTapQrClick = async (groupId: string) => {
    setTileError(null);
    setLaunchingGroupId(groupId);
    try {
      await onOneTapQr(groupId);
    } catch (err) {
      setTileError(formatAppError(err, 'QR受付を起動できませんでした。'));
    } finally {
      setLaunchingGroupId(null);
    }
  };

  const handleCreateGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateGroupError(null);
    if (!groupName.trim()) {
      setCreateGroupError('クラス名・部活名を入力してください。');
      return;
    }
    setCreatingGroup(true);
    try {
      await createGroup(groupName, groupDesc);
      setGroupName('');
      setGroupDesc('');
      setShowCreateModal(false);
    } catch (err) {
      setCreateGroupError(formatAppError(err, 'クラスの作成に失敗しました。'));
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleAcceptInvite = async (inv: GroupInvite) => {
    setInviteError(null);
    setJoinedClassBanner(null);
    const code = inviteCodes[inv.inviteId] ?? '';
    if (!code.trim()) {
      setInviteError('メールに記載された認証コードを入力してください。');
      return;
    }
    setAcceptingInviteId(inv.inviteId);
    try {
      await acceptInvite(inv, code);
      clearDeepLinkInvite();
      markJoinCompleted({ groupId: inv.groupId, groupName: inv.groupName, alreadyMember: false }, '');
    } catch (err) {
      setInviteError(formatAppError(err, '招待の認証に失敗しました。'));
    } finally {
      setAcceptingInviteId(null);
    }
  };

  const ownedGroups = useMemo(
    () =>
      groups.filter(
        (g) => g.ownerId === user?.uid || (g.subOwnerIds ?? []).includes(user?.uid ?? ''),
      ),
    [groups, user?.uid],
  );
  const memberGroups = useMemo(
    () =>
      groups.filter(
        (g) => g.ownerId !== user?.uid && !(g.subOwnerIds ?? []).includes(user?.uid ?? ''),
      ),
    [groups, user?.uid],
  );

  const historyGroup: ClubGroup | null = useMemo(
    () => groups.find((g) => g.groupId === historyGroupId) ?? null,
    [groups, historyGroupId],
  );
  const historyRecords = useMemo(() => {
    if (!historyGroupId || activeGroupId !== historyGroupId || !user) return [];
    return records
      .filter((r) => r.uid === user.uid && r.groupId === historyGroupId)
      .sort((a, b) => b.scannedAtMs - a.scannedAtMs);
  }, [historyGroupId, activeGroupId, user, records]);

  const historyStats = useMemo(() => {
    const present = historyRecords.filter((r) => r.status === 'present').length;
    const late = historyRecords.filter((r) => r.status === 'late').length;
    const excused = historyRecords.filter((r) => r.status === 'excused').length;
    const total = Math.max(historyGroup?.totalSessions ?? 0, historyRecords.length);
    const denom = Math.max(0, total - excused);
    const rate =
      denom === 0 ? (total === 0 ? 0 : 100) : Math.round(((present + late) / denom) * 1000) / 10;
    return { present, late, excused, total, rate };
  }, [historyRecords, historyGroup]);

  const openMemberHistory = (groupId: string) => {
    setActiveGroupId(groupId);
    setHistoryGroupId(groupId);
  };

  const openJoinedClass = (groupId: string) => {
    const target = groups.find((g) => g.groupId === groupId);
    if (
      target &&
      (target.ownerId === user?.uid || (target.subOwnerIds ?? []).includes(user?.uid ?? ''))
    ) {
      onOpenManage(groupId);
    } else {
      openMemberHistory(groupId);
    }
  };

  const showDeepLinkStatusBanner = Boolean(joiningDeepLink || deepLinkJoinError);

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      {/* Deep-Link Auto-Join Status / Error Banner */}
      <AnimatePresence mode="popLayout">
        {showDeepLinkStatusBanner && (
          <motion.section
            key="deeplink-join-banner"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
            aria-label="招待リンクの参加状況"
            className="oa-surface p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 border-[color:var(--leaf)]"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              {joiningDeepLink ? (
                <Loader2
                  className="w-5 h-5 text-[color:var(--leaf)] shrink-0 mt-0.5 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <UserPlus
                  className="w-5 h-5 text-[color:var(--leaf)] shrink-0 mt-0.5"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <div className="text-sm font-bold text-[color:var(--ink)]">
                  {joiningDeepLink
                    ? '招待を確認してクラスに参加しています...'
                    : '招待リンクを処理できませんでした'}
                </div>
                <p className="text-xs text-[color:var(--moss)] mt-0.5">
                  {joiningDeepLink
                    ? `ログイン中のGoogleアカウント（${user?.email}）をクラスへ登録しています。`
                    : '内容を確認して再試行するか、クラス管理者に招待QRの再発行をご依頼ください。'}
                </p>
                {deepLinkJoinError && (
                  <div role="alert" className="oa-banner-error mt-2 p-2.5 text-xs">
                    {deepLinkJoinError}
                  </div>
                )}
              </div>
            </div>
            {deepLinkJoinError && !joiningDeepLink && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void executeDeepLinkJoin()}
                  className="oa-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs whitespace-nowrap"
                >
                  <span>再試行する</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearDeepLinkJoinToken();
                    clearDeepLinkInvite();
                    setDeepLinkJoinError(null);
                  }}
                  className="oa-btn-secondary px-3 py-2 text-xs whitespace-nowrap"
                >
                  閉じる
                </button>
              </div>
            )}
          </motion.section>
        )}
      </AnimatePresence>

      {/* Pending Email Invitations */}
      <AnimatePresence>
        {myPendingInvites.length > 0 && (
          <motion.section
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
            aria-label="招待通知"
            className="oa-surface p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-[color:var(--ink)] whitespace-nowrap">
                <Mail className="w-4 h-4 text-[color:var(--warn)] shrink-0" aria-hidden="true" />
                <span>新しいクラスへの招待（{myPendingInvites.length}件）</span>
              </div>
              <span className="text-xs text-[color:var(--moss)] whitespace-nowrap">
                認証コードを入力して参加
              </span>
            </div>

            {inviteError && (
              <div role="alert" className="oa-banner-error p-2.5 text-xs">
                {inviteError}
              </div>
            )}

            <div className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]">
              {myPendingInvites.map((inv) => (
                <div
                  key={inv.inviteId}
                  className="py-2.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[color:var(--ink)] truncate">{inv.groupName}</div>
                    <div className="text-xs text-[color:var(--moss)] truncate">
                      招待元: {inv.invitedByEmail}
                      {inv.label ? ` · ${inv.label}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    <div className="relative flex-1 min-w-[140px] sm:flex-none sm:w-36">
                      <KeyRound
                        className="w-3.5 h-3.5 text-[color:var(--moss)] opacity-75 absolute left-2.5 top-1/2 -translate-y-1/2"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        aria-label={`${inv.groupName} の6桁認証コード`}
                        value={inviteCodes[inv.inviteId] ?? ''}
                        onChange={(e) =>
                          setInviteCodes((prev) => ({
                            ...prev,
                            [inv.inviteId]: e.target.value.toUpperCase(),
                          }))
                        }
                        placeholder="コード入力"
                        maxLength={16}
                        className="w-full pl-8 pr-2.5 py-1.5 text-xs font-mono uppercase placeholder:text-[color:color-mix(in_srgb,var(--ink)_48%,transparent)]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAcceptInvite(inv)}
                      disabled={acceptingInviteId === inv.inviteId}
                      className="oa-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0"
                    >
                      <span>{acceptingInviteId === inv.inviteId ? '認証中...' : '認証して参加'}</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* TOP-CENTER HERO: Compact Horizontal on Desktop, Stacked on Mobile */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
        aria-label="QR出席・招待スキャン"
        className="oa-surface px-4 py-4 sm:px-6 sm:py-5"
      >
        <div className="max-w-3xl mx-auto flex flex-col md:flex-row items-center justify-center gap-5 md:gap-8">
          {/* 1:1 Square Camera Preview */}
          <div
            data-testid="camera-preview-square"
            className="w-44 sm:w-48 aspect-square shrink-0 bg-[color:var(--ink)] rounded-2xl overflow-hidden relative flex items-center justify-center border border-[color:color-mix(in_srgb,var(--ink)_20%,transparent)]"
          >
            {/* Always-mounted video element so WebKit/iOS Safari binds stream & plays on 1st tap */}
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${
                cameraActive ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
            />

            {!cameraActive && (
              <div className="relative z-10 flex flex-col items-center justify-center p-4 space-y-2 text-[color:var(--foam)] text-center">
                <Camera className="w-8 h-8 text-[color:var(--lime)] opacity-85" aria-hidden="true" />
                <span className="text-xs opacity-75 leading-relaxed">
                  {cameraOpening ? 'カメラを起動しています...' : 'カメラプレビュー（1:1）'}
                </span>
              </div>
            )}

            {/* Smooth Animated Scan Laser Beam while Camera is Active */}
            {cameraActive && !submittingScan && (
              <motion.div
                aria-hidden="true"
                initial={{ y: -64, opacity: 0.5 }}
                animate={{ y: [-64, 64, -64], opacity: [0.55, 0.95, 0.55] }}
                transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
                className="motion-reduce:hidden pointer-events-none absolute left-4 right-4 h-0.5 rounded-full bg-[color:var(--lime)]"
              />
            )}

            {/* Live Bottom Hint inside Camera Frame */}
            {cameraActive && !submittingScan && (
              <div className="pointer-events-none absolute bottom-2.5 inset-x-2.5 flex justify-center">
                <span className="px-2 py-0.5 rounded-md bg-[#0d1b1b]/80 text-[11px] font-medium text-[color:var(--foam)] backdrop-blur-xs text-center leading-snug">
                  {scanHint || 'QRコードを枠内に合わせてください'}
                </span>
              </div>
            )}

            {/* Processing Overlay while Joining or Checking In */}
            <AnimatePresence>
              {submittingScan && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14 }}
                  className="absolute inset-0 bg-[#0d1b1b]/80 backdrop-blur-xs flex flex-col items-center justify-center p-4 gap-2 text-[color:var(--foam)]"
                >
                  <Loader2 className="w-6 h-6 text-[color:var(--lime)] animate-spin" aria-hidden="true" />
                  <span className="text-xs font-semibold">{scanStatusLabel}</span>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Viewfinder Corner Brackets */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-3.5 rounded-lg"
            >
              <span className="absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 border-[color:var(--lime)] rounded-tl-sm" />
              <span className="absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 border-[color:var(--lime)] rounded-tr-sm" />
              <span className="absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 border-[color:var(--lime)] rounded-bl-sm" />
              <span className="absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 border-[color:var(--lime)] rounded-br-sm" />
            </div>
            <canvas ref={canvasRef} className="hidden" />
          </div>

          {/* Right Side (Desktop) / Below (Mobile): Heading, Status, Primary Actions */}
          <div className="flex-1 min-w-0 w-full flex flex-col items-center md:items-start text-center md:text-left space-y-3">
            <div className="space-y-0.5">
              <h1
                className="text-xl sm:text-2xl font-medium text-[color:var(--ink)] tracking-tight"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                QRスキャン
              </h1>
              <p className="text-xs text-[color:var(--moss)]">
                出席QR・招待用QRをかざすだけで即座に記録・クラス参加が完了します
              </p>
            </div>

            <AnimatePresence mode="popLayout">
              {scanSuccess && (
                <motion.div
                  key="checkin-success"
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  role="status"
                  data-testid="checkin-success-banner"
                  className="oa-banner-ok w-full p-2.5 flex items-center gap-2 text-left"
                >
                  <CheckCircle2 className="w-4 h-4 text-[color:var(--leaf)] shrink-0" aria-hidden="true" />
                  <div className="text-xs font-bold">
                    「{scanSuccess.sessionTitle}」の{scanSuccess.status === 'late' ? '遅刻' : '出席'}を記録しました
                  </div>
                </motion.div>
              )}

              {joinedClassBanner && (
                <motion.div
                  key="join-success"
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                  role="status"
                  data-testid="join-success-banner"
                  className="oa-banner-ok w-full p-3 flex flex-wrap items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-4 h-4 text-[color:var(--leaf)] shrink-0" aria-hidden="true" />
                    <div className="text-xs font-bold min-w-0 break-words">
                      {joinedClassBanner.message}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openJoinedClass(joinedClassBanner.groupId)}
                    className="oa-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                  >
                    <span>クラスに入る</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </motion.div>
              )}

              {scanError && (
                <motion.div
                  key="scan-error"
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                  role="alert"
                  className="oa-banner-error w-full p-2.5 text-xs text-left leading-relaxed"
                >
                  {scanError}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Primary Read Action Button */}
            <div className="w-full flex flex-wrap items-center justify-center md:justify-start gap-2.5">
              {!cameraActive ? (
                <button
                  type="button"
                  disabled={cameraOpening || submittingScan}
                  onClick={startCamera}
                  className="oa-btn-primary inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm whitespace-nowrap shrink-0"
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  {cameraOpening ? '起動中...' : scanError ? 'もう一度読み取る' : 'QRを読み取る'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="oa-btn-danger inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm whitespace-nowrap shrink-0"
                >
                  <StopCircle className="w-4 h-4" aria-hidden="true" />
                  カメラを停止
                </button>
              )}

              {isDemoMode && anyActiveDemoSession && (
                <button
                  type="button"
                  disabled={submittingScan}
                  onClick={() =>
                    submitParsedQr(
                      encodeQrPayload(
                        anyActiveDemoSession.groupId,
                        anyActiveDemoSession.sessionId,
                        anyActiveDemoSession.activeToken,
                      ),
                      'qr',
                    )
                  }
                  className="oa-btn-secondary inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm whitespace-nowrap shrink-0"
                >
                  <QrCode className="w-4 h-4 text-[color:var(--leaf)]" aria-hidden="true" />
                  表示中のQRをスキャン（デモ）
                </button>
              )}
            </div>

            {/* Compact Disclosure for Manual Entry & Optional Note */}
            <div className="w-full">
              <button
                type="button"
                aria-expanded={showManualPanel}
                onClick={() => setShowManualPanel((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[color:var(--leaf)] underline-offset-4 hover:underline transition-colors"
              >
                <span>URL・コード手入力 / 連絡メモ</span>
                {showManualPanel ? (
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>

            <AnimatePresence initial={false}>
              {showManualPanel && (
                <motion.form
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                  onSubmit={handleManualSubmit}
                  className="mt-3 pt-3 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] text-left space-y-2.5"
                >
                  <div>
                    <label htmlFor="home-checkin-note" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                      連絡メモ（出席時の早退・遅刻連絡など・任意）
                    </label>
                    <input
                      id="home-checkin-note"
                      type="text"
                      maxLength={200}
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="例: 17:30に塾のため早退します"
                      className="w-full px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="home-manual-qr" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                      招待URL・招待トークン・出席QRコード文字列を入力
                    </label>
                    <div className="flex flex-wrap sm:flex-nowrap gap-2">
                      <input
                        id="home-manual-qr"
                        type="text"
                        value={manualInput}
                        onChange={(e) => setManualInput(e.target.value)}
                        placeholder="https://1attend.max7.work/?joinToken=... または トークン"
                        className="flex-1 min-w-0 px-3 py-2 text-xs font-mono"
                      />
                      <button
                        type="button"
                        disabled={submittingScan}
                        onClick={() => void handlePasteAndRun()}
                        className="oa-btn-secondary inline-flex items-center gap-1 px-3 py-2 text-xs whitespace-nowrap shrink-0"
                        title="クリップボードから貼り付けて参加"
                      >
                        <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>貼付実行</span>
                      </button>
                      <button
                        type="submit"
                        disabled={submittingScan}
                        className="oa-btn-primary px-4 py-2 text-xs whitespace-nowrap shrink-0"
                      >
                        {submittingScan ? '処理中...' : '実行'}
                      </button>
                    </div>
                  </div>
                </motion.form>
              )}
            </AnimatePresence>
            </div>
          </div>
        </div>
      </motion.section>

      {tileError && (
        <div role="alert" className="oa-banner-error p-3 text-sm">
          {tileError}
        </div>
      )}

      {/* BELOW HERO: Owner Class Tile Grid */}
      {isAnyManager && (
        <section aria-label="管理中のクラス一覧" className="space-y-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-baseline gap-2.5">
              <h2
                className="text-lg font-medium text-[color:var(--ink)]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                管理中のクラス一覧
              </h2>
              <span className="text-xs font-mono tabular-nums text-[color:var(--moss)]">
                {ownedGroups.length}件
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="oa-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              クラスを作成
            </button>
          </div>

          <div
            data-testid="owner-class-tiles"
            className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4"
          >
            <AnimatePresence initial={false}>
              {ownedGroups.map((group) => {
                const isReceiving = Boolean(activeSessionByGroup[group.groupId]);
                const isLaunching = launchingGroupId === group.groupId;
                return (
                  <motion.article
                    key={group.groupId}
                    layout="position"
                    initial={{ opacity: 0, y: 8, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.98 }}
                    transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                    data-testid={`class-tile-${group.groupId}`}
                    className="oa-surface oa-tile-interactive p-5 flex flex-col justify-between gap-4 hover:border-[color:var(--leaf)]"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span
                          className={
                            isReceiving
                              ? 'font-semibold text-[color:var(--leaf)]'
                              : 'text-[color:var(--moss)] opacity-75'
                          }
                        >
                          {isReceiving ? 'QR受付中' : '待機中'}
                        </span>
                        <span aria-hidden="true" className="opacity-30">
                          ·
                        </span>
                        <span className="text-[color:var(--moss)] font-mono tabular-nums">
                          メンバー {group.memberCount}名 · 実施 {group.totalSessions}回
                        </span>
                      </div>

                      <h3 className="text-base font-bold text-[color:var(--ink)] truncate">
                        {group.name}
                      </h3>

                      <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_65%,transparent)] line-clamp-1">
                        {group.description || '出欠管理グループ'}
                      </p>
                    </div>

                    {/* One-Tap QR Display & Manage Controls */}
                    <div className="pt-3 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={isLaunching}
                        onClick={() => void handleOneTapQrClick(group.groupId)}
                        aria-label={`${group.name} のQR表示`}
                        className="oa-btn-primary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap"
                      >
                        <QrCode className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{isLaunching ? '起動中...' : 'QR表示'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenManage(group.groupId)}
                        aria-label={`${group.name} を管理`}
                        className="oa-btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>管理</span>
                      </button>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        </section>
      )}

      {/* Member / Student Joined Classes Section */}
      {memberGroups.length > 0 && (
        <section id="member-classes-section" aria-label="参加中のクラス" className="space-y-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-baseline gap-2.5">
              <h2
                className="text-lg font-medium text-[color:var(--ink)]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                参加中のクラス
              </h2>
              <span className="text-xs font-mono tabular-nums text-[color:var(--moss)]">
                {memberGroups.length}件
              </span>
            </div>
            {!isAnyManager && (
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="oa-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                クラスを作成
              </button>
            )}
          </div>

          <div
            data-testid="member-class-tiles"
            className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4"
          >
            <AnimatePresence initial={false}>
              {memberGroups.map((group) => {
                const isNewlyJoined = joinedHighlightGroupId === group.groupId;
                return (
                  <motion.article
                    key={group.groupId}
                    layout="position"
                    initial={{ opacity: 0, y: 10, scale: 0.975 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.97 }}
                    transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                    data-testid={`class-tile-${group.groupId}`}
                    className={`oa-surface oa-tile-interactive p-5 flex flex-col justify-between gap-4 ${
                      isNewlyJoined
                        ? 'border-[color:var(--leaf)] ring-2 ring-[color:color-mix(in_srgb,var(--lime)_55%,transparent)]'
                        : 'hover:border-[color:var(--leaf)]'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2 text-xs text-[color:var(--moss)]">
                        {isNewlyJoined && (
                          <span className="font-semibold text-[color:var(--leaf)]">
                            新規参加 ·
                          </span>
                        )}
                        <span>担当: {group.ownerName}</span>
                        <span aria-hidden="true" className="opacity-30">
                          ·
                        </span>
                        <span className="font-mono tabular-nums">
                          実施 {group.totalSessions}回
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-[color:var(--ink)] truncate">{group.name}</h3>
                      <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_65%,transparent)] line-clamp-1">
                        {group.description || '参加中の部活・クラス'}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]">
                      <button
                        type="button"
                        onClick={() => openMemberHistory(group.groupId)}
                        className="oa-btn-secondary w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap"
                      >
                        <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>自分の出席履歴を見る</span>
                      </button>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        </section>
      )}

      {/* Loading Skeleton while Firestore classes resolve */}
      {groupsLoading && groups.length === 0 && (
        <section aria-label="クラスを読み込み中" className="space-y-3.5">
          <div className="flex items-center gap-2 text-sm text-[color:var(--moss)]">
            <Loader2 className="w-4 h-4 animate-spin text-[color:var(--leaf)]" aria-hidden="true" />
            <span>参加中のクラスを読み込んでいます...</span>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[0, 1].map((idx) => (
              <div
                key={idx}
                className="oa-surface p-5 space-y-3 motion-reduce:animate-none animate-pulse"
              >
                <div className="h-3 w-28 rounded bg-[color:color-mix(in_srgb,var(--ink)_12%,transparent)]" />
                <div className="h-5 w-40 rounded bg-[color:color-mix(in_srgb,var(--ink)_16%,transparent)]" />
                <div className="h-3 w-48 rounded bg-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]" />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Empty State when user truly has zero classes */}
      {!groupsLoading && groups.length === 0 && (
        <section className="oa-surface p-6 text-center space-y-3">
          <h2 className="text-base font-bold text-[color:var(--ink)]">参加しているクラスがありません</h2>
          <p className="text-xs text-[color:var(--moss)] max-w-md mx-auto leading-relaxed">
            先生・顧問から招待用QRコードや招待メールが届いている場合は上のスキャナーまたは招待欄から参加できます。新しくクラスを作成する場合は下のボタンから開始できます。
          </p>
          <div>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="oa-btn-primary inline-flex items-center gap-1.5 px-4 py-2.5 text-sm"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              新しいクラスを作成（親アカウント）
            </button>
          </div>
        </section>
      )}

      {/* Create Group Modal */}
      <AnimatePresence>
        {showCreateModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 bg-[#0d1b1b]/45 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="create-class-title"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-md w-full p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-3">
                <h2
                  id="create-class-title"
                  className="text-lg font-medium text-[color:var(--ink)]"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  新しいクラスを作成
                </h2>
                <button
                  type="button"
                  aria-label="閉じる"
                  onClick={() => setShowCreateModal(false)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {createGroupError && (
                <div role="alert" className="oa-banner-error p-3 text-xs">
                  {createGroupError}
                </div>
              )}

              <form onSubmit={handleCreateGroupSubmit} className="space-y-4">
                <div>
                  <label htmlFor="modal-group-name" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                    クラス名・部活名
                  </label>
                  <input
                    id="modal-group-name"
                    type="text"
                    required
                    maxLength={80}
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="例: バスケットボール部"
                    className="w-full px-3.5 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="modal-group-desc" className="block text-xs font-medium text-[color:var(--moss)] mb-1">
                    説明・活動概要（任意）
                  </label>
                  <input
                    id="modal-group-desc"
                    type="text"
                    maxLength={240}
                    value={groupDesc}
                    onChange={(e) => setGroupDesc(e.target.value)}
                    placeholder="例: 放課後練習・大会遠征の出欠管理"
                    className="w-full px-3.5 py-2.5 text-sm"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(false)}
                    className="oa-btn-secondary px-4 py-2 text-xs"
                  >
                    キャンセル
                  </button>
                  <button
                    type="submit"
                    disabled={creatingGroup}
                    className="oa-btn-primary px-4 py-2 text-xs"
                  >
                    {creatingGroup ? '作成中...' : '作成する'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Student Personal History Modal */}
      <AnimatePresence>
        {historyGroup && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 bg-[#0d1b1b]/45 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="student-history-title"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="oa-surface bg-white/95 max-w-lg w-full p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="student-history-title" className="text-base font-bold text-[color:var(--ink)] truncate">
                    {historyGroup.name} · あなたの出席履歴
                  </h2>
                  <p className="text-xs text-[color:var(--moss)] mt-0.5 font-mono tabular-nums">
                    出席率 {historyStats.rate}% · 出席 {historyStats.present} · 遅刻 {historyStats.late} · 公欠 {historyStats.excused}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="閉じる"
                  onClick={() => setHistoryGroupId(null)}
                  className="p-1.5 text-[color:var(--moss)] hover:text-[color:var(--ink)] rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {historyRecords.length === 0 ? (
                <p className="text-sm text-[color:var(--moss)] py-6 text-center">
                  まだ出席履歴がありません。
                </p>
              ) : (
                <ul className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_10%,transparent)] max-h-80 overflow-y-auto">
                  {historyRecords.map((rec) => (
                    <li
                      key={rec.attendanceId}
                      className="py-2.5 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[color:var(--ink)] truncate">{rec.sessionTitle}</div>
                        <div className="text-xs text-[color:var(--moss)] font-mono tabular-nums">
                          {formatTimestampJa(rec.scannedAtMs)}
                        </div>
                      </div>
                      <StatusIndicator status={rec.status} />
                    </li>
                  ))}
                </ul>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
