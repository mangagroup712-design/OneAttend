import { useState } from 'react';
import { BarChart3, Download, MailCheck, QrCode, ShieldCheck, UserCheck } from 'lucide-react';
import { useClub } from '../context/ClubContext';
import { AccountMenu } from './AccountMenu';

export function LoginScreen() {
  const { loginWithGoogle, enterDemoMode, deepLinkJoinToken, deepLinkInvite } = useClub();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasPendingDeepLink = Boolean(deepLinkJoinToken || deepLinkInvite);

  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ログインに失敗しました。';
      setError(
        msg.includes('popup-closed-by-user')
          ? 'ログインウィンドウが閉じられました。もう一度お試しください。'
          : `Googleログインに失敗しました: ${msg}`,
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="oa-page">
      <header className="oa-topbar relative z-30">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <span className="oa-brand text-2xl whitespace-nowrap shrink-0">
            OneAttend
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[color:var(--moss)]">
            <a
              href="#features"
              className="hover:text-[color:var(--leaf)] underline-offset-4 hover:underline transition-colors whitespace-nowrap shrink-0"
            >
              主な機能
            </a>
            <a
              href="#security"
              className="hover:text-[color:var(--leaf)] underline-offset-4 hover:underline transition-colors whitespace-nowrap shrink-0"
            >
              セキュリティ設計
            </a>
            <a
              href="#workflow"
              className="hover:text-[color:var(--leaf)] underline-offset-4 hover:underline transition-colors whitespace-nowrap shrink-0"
            >
              利用の流れ
            </a>
          </nav>
          <AccountMenu onGoogleLogin={handleGoogleLogin} loginLoading={loading} />
        </div>
      </header>

      <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-6 py-12 lg:py-16 space-y-14">
        <section className="grid lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-center space-y-5">
            <div className="oa-brand text-5xl sm:text-6xl lg:text-7xl leading-[0.95]">
              OneAttend
            </div>
            <h1
              className="text-2xl sm:text-3xl font-medium leading-snug text-[color:var(--moss)] [text-wrap:balance]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              QRコードスキャンで出席を記録し、参加率をリアルタイムに可視化。
            </h1>
            <p className="text-base text-[color:color-mix(in_srgb,var(--ink)_74%,transparent)] leading-relaxed max-w-2xl">
              先生・顧問側が提示する動的ワンタイムQRコードを生徒がスキャンするだけで出席を即座に記録。Googleアカウント認証と招待QR・認証コードによる二段階参加制限、CSVエクスポート、親アカウント権限譲渡まで安全に運用できます。
            </p>

            {hasPendingDeepLink && (
              <div role="status" className="oa-banner-ok p-3.5 text-sm font-medium">
                クラス招待リンクを読み込みました。Googleアカウントでログインすると自動でクラスに参加できます。
              </div>
            )}

            {error && (
              <div role="alert" className="oa-banner-error p-3.5 text-sm">
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={loading}
                className="oa-btn-primary inline-flex items-center justify-center gap-2.5 px-6 py-3.5 text-sm whitespace-nowrap"
              >
                <UserCheck className="w-4 h-4" aria-hidden="true" />
                {loading ? '認証中...' : 'Googleアカウントでログイン'}
              </button>
              <button
                type="button"
                onClick={() => enterDemoMode('owner')}
                className="oa-btn-secondary inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm whitespace-nowrap"
              >
                デモモードで体験する
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[color:var(--leaf)] font-medium pt-1">
              <span>Google認証必須</span>
              <span aria-hidden="true">·</span>
              <span>動的QRトークン自動更新</span>
              <span aria-hidden="true">·</span>
              <span>Excel対応UTF-8 BOM CSV出力</span>
            </div>
          </div>

          <div className="lg:col-span-5 oa-surface p-6 flex flex-col justify-between space-y-6">
            <div>
              <div className="text-xs font-semibold text-[color:var(--leaf)]">
                セキュリティ設計
              </div>
              <h2
                className="text-xl font-medium text-[color:var(--ink)] mt-1 [text-wrap:balance]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                限定メンバーのみ出席できる4層ガード
              </h2>
            </div>

            <div className="divide-y divide-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]">
              <div className="py-3.5 first:pt-0 flex items-start gap-3">
                <MailCheck className="w-4 h-4 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-[color:var(--ink)]">
                    自動メール招待＋招待用QR認証
                  </div>
                  <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] mt-0.5 leading-relaxed">
                    親アカウントがメールアドレスまたは招待QRで招待。認証されたGoogleアカウント本人のみがグループへ参加できます。
                  </p>
                </div>
              </div>

              <div className="py-3.5 flex items-start gap-3">
                <QrCode className="w-4 h-4 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-[color:var(--ink)]">
                    動的ワンタイムQRコード
                  </div>
                  <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] mt-0.5 leading-relaxed">
                    30秒ごとに自動更新されるトークンを検証。スクリーンショットの使い回しや時間外スキャンを防ぎます。
                  </p>
                </div>
              </div>

              <div className="py-3.5 flex items-start gap-3">
                <ShieldCheck className="w-4 h-4 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-[color:var(--ink)]">
                    1人1回制限と親権限管理
                  </div>
                  <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] mt-0.5 leading-relaxed">
                    データベースのルール層で重複記録・外部ユーザー書込を遮断。親権限の譲渡も安全に実行できます。
                  </p>
                </div>
              </div>

              <div className="py-3.5 last:pb-0 flex items-start gap-3">
                <Download className="w-4 h-4 text-[color:var(--leaf)] mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-[color:var(--ink)]">
                    リアルタイム集計とCSV出力
                  </div>
                  <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] mt-0.5 leading-relaxed">
                    出席率の推移をグラフで即座に確認でき、日別履歴・メンバー別出席率をCSV形式でダウンロードできます。
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section
          id="features"
          className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5 pt-6 border-t border-[color:color-mix(in_srgb,var(--ink)_12%,transparent)]"
        >
          <div className="oa-surface p-5 space-y-2">
            <QrCode className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[color:var(--ink)]">QRコード＆デジタル時計表示</h3>
            <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_72%,transparent)] leading-relaxed">
              モニターやタブレットにQRコードとデジタル時計を大きく並べて表示。遅刻時刻を過ぎると時計が赤く切り替わります。
            </p>
          </div>
          <div className="oa-surface p-5 space-y-2">
            <BarChart3 className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[color:var(--ink)]">出席率グラフ＆遅刻・公欠管理</h3>
            <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_72%,transparent)] leading-relaxed">
              活動ごとの出席率推移や部員別の出席内訳（出席・遅刻・公欠・欠席）をグラフで把握できます。
            </p>
          </div>
          <div id="security" className="oa-surface p-5 space-y-2">
            <ShieldCheck className="w-5 h-5 text-[color:var(--leaf)]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[color:var(--ink)]">親アカウント限定管理＆譲渡</h3>
            <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_72%,transparent)] leading-relaxed">
              メンバーの招待・削除・権限譲渡は親アカウントのみが実行可能。年度の代替わりにも対応します。
            </p>
          </div>
        </section>

        <section id="workflow" className="oa-surface p-6">
          <h2
            className="text-lg font-medium text-[color:var(--ink)]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            導入・運用の3ステップ
          </h2>
          <div className="grid md:grid-cols-3 gap-6 mt-4">
            <div className="space-y-1">
              <div className="text-xs font-mono text-[color:var(--leaf)] font-semibold">
                01. グループ作成と招待
              </div>
              <p className="text-sm text-[color:var(--ink)] font-semibold">
                親アカウントで部活を作成し部員を招待
              </p>
              <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] leading-relaxed">
                メール自動送信と認証コード、または招待用QRコードで安全にメンバーを迎えられます。
              </p>
            </div>
            <div className="space-y-1">
              <div className="text-xs font-mono text-[color:var(--leaf)] font-semibold">
                02. 本人認証とQRスキャン
              </div>
              <p className="text-sm text-[color:var(--ink)] font-semibold">
                生徒がGoogleログイン後に認証して参加
              </p>
              <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] leading-relaxed">
                参加後はカメラで先生のQRコードをスキャンするだけで出席・遅刻が自動記録されます。
              </p>
            </div>
            <div className="space-y-1">
              <div className="text-xs font-mono text-[color:var(--leaf)] font-semibold">
                03. リアルタイム集計とCSV出力
              </div>
              <p className="text-sm text-[color:var(--ink)] font-semibold">
                ダッシュボードで出席率を確認・保存
              </p>
              <p className="text-xs text-[color:color-mix(in_srgb,var(--ink)_70%,transparent)] leading-relaxed">
                公欠の手動調整や、提出用のCSVデータ出力もワンクリックで完了します。
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 max-w-6xl w-full mx-auto px-6 py-6 text-xs text-[color:color-mix(in_srgb,var(--ink)_55%,transparent)] flex flex-wrap items-center justify-between gap-2">
        <span>OneAttend · 部活出欠管理システム</span>
        <span className="font-mono">https://1attend.max7.work</span>
      </footer>
    </div>
  );
}
