import { Link } from '@tanstack/react-router'
import { useState, type MouseEvent } from 'react'
import { UilTimes } from '@/components/Icons'
import { LoomiWordmark } from '@/components/LoomiWordmark'

export interface PublicNavbarProps {
  /** 'fixed' on the landing page (/), 'sticky' on secondary public pages (/track, etc.) */
  positioning?: 'fixed' | 'sticky'
  /** Active link highlight hint */
  activePath?: '/' | '/track'
  /** Optional smooth-scroll handler when already on / */
  onLogoClick?: (event: MouseEvent<HTMLAnchorElement>) => void
  /** Optional smooth-scroll handler for #how-it-works when already on / */
  onHowItWorksClick?: (event: MouseEvent<HTMLAnchorElement>) => void
}

export function PublicNavbar({
  positioning = 'sticky',
  activePath,
  onLogoClick,
  onHowItWorksClick,
}: PublicNavbarProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const handleLogo = (event: MouseEvent<HTMLAnchorElement>) => {
    setMobileMenuOpen(false)
    onLogoClick?.(event)
  }

  const handleHowItWorks = (event: MouseEvent<HTMLAnchorElement>) => {
    setMobileMenuOpen(false)
    onHowItWorksClick?.(event)
  }

  const wrapperClass =
    positioning === 'fixed'
      ? 'pointer-events-none fixed inset-x-0 top-0 z-40 pt-4 pb-2'
      : 'sticky top-0 z-30 pt-4 pb-2'

  return (
    <div className={wrapperClass}>
      <div className="mx-auto max-w-7xl px-6 lg:px-10">
        <header className="pointer-events-auto flex items-center justify-between gap-4 rounded-full border border-[#EAE7F2] bg-white/90 px-5 py-2.5 shadow-[0_8px_28px_rgba(28,21,40,0.08)] backdrop-blur-md sm:px-6">
          <Link
            to="/"
            aria-label="Loomi Home"
            data-testid="public-nav-logo"
            onClick={handleLogo}
            className="inline-flex items-center pl-1 transition hover:opacity-80"
          >
            <LoomiWordmark className="h-6 w-auto object-contain sm:h-7" />
          </Link>

          {/* Desktop Navigation — strictly 3 logged-out items */}
          <nav
            aria-label="Primary navigation"
            data-testid="landing-navbar"
            className="hidden items-center gap-6 sm:flex"
          >
            <a
              href={activePath === '/' ? '#how-it-works' : '/#how-it-works'}
              data-testid="nav-how-it-works-link"
              onClick={handleHowItWorks}
              className="text-[13px] font-medium text-[#6B6862] transition hover:text-[#1C1528]"
            >
              How It Works
            </a>
            <Link
              to="/track"
              data-testid="nav-track-link"
              className={`text-[13px] transition hover:text-[#1C1528] ${
                activePath === '/track'
                  ? 'font-semibold text-[#1C1528]'
                  : 'font-medium text-[#6B6862]'
              }`}
            >
              Track Order
            </Link>
            <Link
              to="/auth"
              data-testid="nav-signin-link"
              className="inline-flex items-center rounded-full bg-[#1C1528] px-5 py-2 text-[12.5px] font-semibold text-white transition hover:bg-[#2F2442]"
            >
              Sign In
            </Link>
          </nav>

          {/* Mobile Menu Toggle */}
          <button
            type="button"
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
            data-testid="mobile-menu-toggle"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#EAE7F2] bg-white text-[#1C1528] transition hover:bg-[#F7F6FA] sm:hidden"
          >
            {mobileMenuOpen ? (
              <UilTimes className="h-4 w-4" />
            ) : (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                className="h-4 w-4"
              >
                <line x1="4" y1="7" x2="20" y2="7" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17" x2="20" y2="17" />
              </svg>
            )}
          </button>
        </header>

        {/* Mobile Dropdown Menu — exact same 3 items */}
        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            data-testid="landing-mobile-menu"
            className="pointer-events-auto mt-2.5 flex flex-col gap-2 rounded-[24px] border border-[#EAE7F2] bg-white/95 p-4 shadow-[0_14px_38px_rgba(28,21,40,0.12)] backdrop-blur-md sm:hidden"
          >
            <a
              href={activePath === '/' ? '#how-it-works' : '/#how-it-works'}
              onClick={handleHowItWorks}
              className="rounded-xl px-3.5 py-2.5 text-sm font-medium text-[#1C1528] transition hover:bg-[#F7F6FA]"
            >
              How It Works
            </a>
            <Link
              to="/track"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-xl px-3.5 py-2.5 text-sm font-medium text-[#1C1528] transition hover:bg-[#F7F6FA]"
            >
              Track Order
            </Link>
            <Link
              to="/auth"
              onClick={() => setMobileMenuOpen(false)}
              className="mt-1 inline-flex w-full items-center justify-center rounded-full bg-[#1C1528] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#2F2442]"
            >
              Sign In
            </Link>
          </nav>
        )}
      </div>
    </div>
  )
}
