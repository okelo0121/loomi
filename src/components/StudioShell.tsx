import { Link, useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { LoomiWordmark } from '@/components/LoomiWordmark'
import {
  UilExternalLinkAlt,
  UilSetting,
  UilSignout,
  UilVideo,
  UilWallet,
} from '@/components/Icons'
import type { Creator } from '@/db/schema'

export interface StudioSessionState {
  authenticated: boolean
  creator: Creator | null
  isHandleClaimed: boolean
  providers?: {
    googleOAuth: boolean
    africasTalking: boolean
  }
}

interface StudioShellProps {
  activeTab: 'wallet' | 'upload' | 'settings'
  session: StudioSessionState | null
  onSignedOut?: () => void
  children: ReactNode
}

export function StudioShell({
  activeTab,
  session,
  onSignedOut,
  children,
}: StudioShellProps) {
  const navigate = useNavigate()
  const creator = session?.creator ?? null
  const isHandleClaimed = Boolean(session?.isHandleClaimed && creator)

  const handleSignOut = async () => {
    await fetch('/api/auth/session', { method: 'DELETE' })
    await navigate({ to: '/', replace: true })
    onSignedOut?.()
  }

  return (
    <div className="min-h-screen bg-[#F7F6FA] bg-[radial-gradient(ellipse_at_top,_rgba(109,74,255,0.07),_transparent_55%)] text-[#1C1528]">
      {/* Floating White Pill Top Navigation */}
      <div className="sticky top-0 z-30 pt-4">
        <div className="mx-auto max-w-7xl px-6 lg:px-10">
          <header className="flex flex-wrap items-center justify-between gap-3 rounded-full border border-[#EAE7F2] bg-white/95 px-4 py-2.5 shadow-[0_8px_28px_rgba(28,21,40,0.05)] backdrop-blur-md sm:px-6">
            <div className="flex items-center gap-3">
              <Link
                to="/studio"
                aria-label="Loomi Studio Home"
                className="flex items-center gap-2.5 text-[#1C1528] transition hover:opacity-80"
              >
                <LoomiWordmark className="h-7 w-auto object-contain" />
                <span className="border-l border-[#EAE7F2] pl-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#645E72]">
                  Studio
                </span>
              </Link>

              {creator && (
                <span
                  data-testid="studio-handle-badge"
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px] font-semibold ${
                    isHandleClaimed
                      ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#059669]'
                      : 'border-[#DFD8F7] bg-[#EEEBFA] text-[#6D4AFF]'
                  }`}
                >
                  {isHandleClaimed
                    ? `@${creator.handle}`
                    : 'Claim @handle to publish'}
                </span>
              )}
            </div>

            <nav
              aria-label="Studio navigation"
              className="flex flex-wrap items-center gap-1.5"
            >
              <Link
                to="/studio"
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition ${
                  activeTab === 'wallet'
                    ? 'bg-[#1C1528] text-white shadow-xs'
                    : 'text-[#645E72] hover:bg-[#EEEBFA] hover:text-[#1C1528]'
                }`}
              >
                <UilWallet className="h-3.5 w-3.5" />
                <span>Wallet</span>
              </Link>

              <Link
                to="/studio/upload"
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition ${
                  activeTab === 'upload'
                    ? 'bg-[#1C1528] text-white shadow-xs'
                    : 'text-[#645E72] hover:bg-[#EEEBFA] hover:text-[#1C1528]'
                }`}
              >
                <UilVideo className="h-3.5 w-3.5" />
                <span>Upload &amp; Tag</span>
              </Link>

              <Link
                to="/studio/settings"
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition ${
                  activeTab === 'settings'
                    ? 'bg-[#1C1528] text-white shadow-xs'
                    : 'text-[#645E72] hover:bg-[#EEEBFA] hover:text-[#1C1528]'
                }`}
              >
                <UilSetting className="h-3.5 w-3.5" />
                <span>Settings</span>
              </Link>

              {creator && isHandleClaimed && (
                <Link
                  to="/$handle"
                  params={{ handle: `@${creator.handle}` }}
                  className="inline-flex items-center gap-1 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3.5 py-2 text-xs font-semibold text-[#1C1528] transition hover:border-[#6D4AFF] hover:text-[#6D4AFF]"
                >
                  <span>View @{creator.handle}</span>
                  <UilExternalLinkAlt className="h-3 w-3 text-[#6D4AFF]" />
                </Link>
              )}

              {creator && (
                <button
                  type="button"
                  data-testid="studio-signout-btn"
                  onClick={handleSignOut}
                  className="inline-flex items-center gap-1 rounded-full border border-[#EAE7F2] bg-white px-3.5 py-2 text-xs font-medium text-[#645E72] transition hover:border-[#D4CEE5] hover:bg-[#F7F6FA] hover:text-[#1C1528]"
                >
                  <UilSignout className="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              )}
            </nav>
          </header>
        </div>
      </div>

      <main className="mx-auto max-w-7xl px-6 py-8 sm:py-10 lg:px-10">
        {children}
      </main>
    </div>
  )
}
