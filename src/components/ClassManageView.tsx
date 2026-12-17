import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  FileSpreadsheet,
  QrCode,
  Users,
  Wrench,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useClub } from '../context/ClubContext';
import { scrollToTop } from '../utils/scroll';
import { MemberManagementPanel } from './MemberManagementPanel';
import { OwnerDashboard } from './OwnerDashboard';
import { RecordsCsvPanel } from './RecordsCsvPanel';
import { TerminalDevicePanel } from './TerminalDevicePanel';
import { TerminalSessionSync } from './TerminalSessionSync';

export type ManageSubTab = 'dashboard' | 'members' | 'records' | 'devtools';

interface ClassManageViewProps {
  onBackHome: () => void;
  onOneTapQr: (groupId: string) => Promise<void>;
}

export function ClassManageView({ onBackHome, onOneTapQr }: ClassManageViewProps) {
  const { activeGroup, members, sessions, activeSessionByGroup } = useClub();
  const [subTab, setSubTab] = useState<ManageSubTab>('dashboard');
  const [launchingQr, setLaunchingQr] = useState(false);
  const subTabMountedRef = useRef(false);

  useEffect(() => {
    if (!subTabMountedRef.current) {
      subTabMountedRef.current = true;
      return;
    }
    scrollToTop();
  }, [subTab]);

  if (!activeGroup) return null;

  const isReceiving = Boolean(activeSessionByGroup[activeGroup.groupId]);

  const handleQrClick = async () => {
    setLaunchingQr(true);
    try {
      await onOneTapQr(activeGroup.groupId);
    } finally {
      setLaunchingQr(false);
    }
  };

  const tabs: { id: ManageSubTab; label: string; Icon: typeof BarChart3 }[] = [
    { id: 'dashboard', label: 'ダッシュボード', Icon: BarChart3 },
    { id: 'members', label: 'メンバー・招待', Icon: Users },
    { id: 'records', label: '出欠履歴・CSV', Icon: FileSpreadsheet },
    { id: 'devtools', label: '開発者ツール', Icon: Wrench },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      {/* Compact Class Header + 1-Tap QR CTA */}
      <div className="oa-surface px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackHome}
            aria-label="前の画面に戻る"
            className="oa-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            戻る
          </button>

          <div className="min-w-0">
            <h1
              className="text-xl font-medium text-[color:var(--ink)] truncate"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {activeGroup.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[color:var(--moss)] font-mono tabular-nums">
              <span className={isReceiving ? 'font-semibold text-[color:var(--leaf)]' : 'opacity-75'}>
                {isReceiving ? 'QR受付中' : '待機中'}
              </span>
              <span aria-hidden="true">·</span>
              <span>メンバー {members.length}名</span>
              <span aria-hidden="true">·</span>
              <span>実施 {sessions.length}回</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={launchingQr}
          onClick={() => void handleQrClick()}
          className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm whitespace-nowrap shrink-0"
        >
          <QrCode className="w-4 h-4" aria-hidden="true" />
          {launchingQr ? '起動中...' : isReceiving ? 'QR表示を開く' : 'QR受付を開始'}
        </button>
      </div>

      <TerminalSessionSync groupId={activeGroup.groupId} browserReceiving={isReceiving} />

      {/* Single-Line Segmented Tabs */}
      <div
        role="tablist"
        aria-label="クラス管理タブ"
        className="inline-flex flex-wrap items-center gap-1 p-1 bg-[color:color-mix(in_srgb,var(--ink)_8%,transparent)] rounded-xl"
      >
        {tabs.map(({ id, label, Icon }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[color:var(--ink)] text-[color:var(--lime)] font-semibold'
                  : 'text-[color:var(--moss)] hover:text-[color:var(--ink)]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <motion.div
        key={subTab}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
      >
        {subTab === 'dashboard' && (
          <OwnerDashboard
            onNavigateTab={(next) => {
              if (next === 'kiosk') {
                void handleQrClick();
              } else {
                setSubTab(next);
              }
            }}
          />
        )}
        {subTab === 'members' && <MemberManagementPanel />}
        {subTab === 'records' && <RecordsCsvPanel />}
        {subTab === 'devtools' && <TerminalDevicePanel />}
      </motion.div>
    </div>
  );
}
