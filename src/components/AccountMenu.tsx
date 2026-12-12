import { useEffect, useRef, useState } from 'react';
import { LogOut, User, UserCheck } from 'lucide-react';
import { useClub } from '../context/ClubContext';

interface AccountMenuProps {
  onGoogleLogin?: () => Promise<void> | void;
  loginLoading?: boolean;
}

export function AccountMenu({ onGoogleLogin, loginLoading = false }: AccountMenuProps) {
  const { user, logout } = useClub();
  const [open, setOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setImgFailed(false);
  }, [user?.photoURL]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const showAvatarImage = Boolean(user?.photoURL && !imgFailed);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={user ? 'アカウント情報を開く' : 'ログインメニューを開く'}
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="header-account-button"
        className={`w-10 h-10 rounded-full flex items-center justify-center overflow-hidden transition-transform hover:-translate-y-0.5 cursor-pointer ${
          user
            ? 'bg-[color:var(--ink)] text-[color:var(--lime)] border-[1.5px] border-[color:color-mix(in_srgb,var(--ink)_24%,transparent)]'
            : 'bg-transparent text-[color:var(--ink)] border-[1.5px] border-[color:color-mix(in_srgb,var(--ink)_26%,transparent)] hover:bg-[color:color-mix(in_srgb,var(--ink)_8%,transparent)]'
        }`}
      >
        {showAvatarImage ? (
          <img
            src={user?.photoURL}
            alt={user?.displayName || 'アカウントアイコン'}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <User className="w-5 h-5" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="アカウントメニュー"
          data-testid="header-account-popover"
          className="absolute right-0 mt-2 w-72 oa-surface p-4 shadow-lg z-50"
        >
          {user ? (
            <div className="space-y-3">
              <div className="space-y-0.5 min-w-0">
                <div className="text-sm font-semibold text-[color:var(--ink)] truncate">
                  {user.displayName || 'アカウント'}
                </div>
                <div className="text-xs font-mono text-[color:var(--moss)] opacity-85 break-all">
                  {user.email}
                </div>
              </div>

              <div className="pt-2.5 border-t border-[color:color-mix(in_srgb,var(--ink)_10%,transparent)]">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    void logout();
                  }}
                  className="oa-btn-secondary w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  ログアウト
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              disabled={loginLoading}
              onClick={() => {
                setOpen(false);
                if (onGoogleLogin) {
                  void onGoogleLogin();
                }
              }}
              className="oa-btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs whitespace-nowrap"
            >
              <UserCheck className="w-4 h-4" aria-hidden="true" />
              {loginLoading ? '認証中...' : 'Googleでログイン'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
