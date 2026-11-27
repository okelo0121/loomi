import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
} from '@tanstack/react-router'
import { useEffect, useState, type FormEvent, type MouseEvent } from 'react'
import {
  UilArrowRight,
  UilAward,
  UilCheckCircle,
  UilClock,
  UilCommentCheck,
  UilInstagram,
  UilLinkedin,
  UilLock,
  UilMobileAndroid,
  UilMusicNote,
  UilShieldCheck,
  UilTagAlt,
  UilTwitter,
  UilUsersAlt,
  UilVideo,
} from '@/components/Icons'
import { LoomiWordmark } from '@/components/LoomiWordmark'
import { PublicNavbar } from '@/components/PublicNavbar'
import { RevealOnScroll } from '@/components/RevealOnScroll'
import type { PaymentRail } from '@/db/schema'
import { formatMoney, normalizeHandle } from '@/lib/lookbook-helpers'
import { getAuthSessionStatusFn } from '@/server/session'

interface ShowcaseLook {
  id: string
  slug: string
  title: string
  shortLabel: string
  creatorHandle: string
  brandName: string
  priceKes: number
  priceUsdCents: number
  imageUrl: string
}

const SHOWCASE_LOOKS: ShowcaseLook[] = [
  {
    id: 'maasai-shuka-denim-jacket',
    slug: 'maasai-shuka-denim-jacket',
    title: 'Maasai Shuka Panel Denim Jacket',
    shortLabel: 'Maasai Shuka Denim',
    creatorHandle: 'amara',
    brandName: 'Kawangware Studio',
    priceKes: 4500,
    priceUsdCents: 3500,
    imageUrl: '/images/maasai-denim.jpg',
  },
  {
    id: 'zuri-kiondo-silk-slip',
    slug: 'zuri-kiondo-silk-slip',
    title: 'Zuri Sunset Silk Slip Dress',
    shortLabel: 'Zuri Sunset Silk',
    creatorHandle: 'amara',
    brandName: 'Zuri Atelier',
    priceKes: 5200,
    priceUsdCents: 4200,
    imageUrl: '/images/zuri-slip.jpg',
  },
  {
    id: 'nairobi-sun-linen-set',
    slug: 'nairobi-sun-linen-set',
    title: 'Nairobi Sun Two-Piece Linen Set',
    shortLabel: 'Nairobi Sun Linen',
    creatorHandle: 'amara',
    brandName: 'Kawangware Studio',
    priceKes: 3800,
    priceUsdCents: 3000,
    imageUrl: '/images/kawangware-street.jpg',
  },
]

const TESTIMONIALS = [
  {
    id: 'amani',
    name: 'Amani K.',
    location: 'Nairobi Stylist',
    avatar: '/images/zuri-slip.jpg',
    quote:
      'Getting paid automatically when my followers shop a tagged reel changed my whole business.',
  },
  {
    id: 'wanjiku',
    name: 'Wanjiku M.',
    location: 'Kilimani Atelier',
    avatar: '/images/maasai-denim.jpg',
    quote:
      'We went from 40 DMs a day to 15-second M-Pesa checkouts with zero abandoned orders.',
  },
  {
    id: 'kofi',
    name: 'Kofi N.',
    location: 'Diaspora Menswear',
    avatar: '/images/kawangware-street.jpg',
    quote:
      'London shoppers pay in USD and our Nairobi studio settles in KES with 48-hour escrow trust.',
  },
] as const

export const Route = createFileRoute('/')({
  beforeLoad: async () => {
    const status = await getAuthSessionStatusFn()
    if (status.authenticated) {
      throw redirect({ to: '/studio' })
    }
  },
  component: LoomiLandingPage,
})

function LoomiLandingPage() {
  const navigate = useNavigate()

  const [handleInput, setHandleInput] = useState('')
  const [handleHint, setHandleHint] = useState<string | null>(null)
  const [newsletterEmail, setNewsletterEmail] = useState('')
  const [newsletterSubscribed, setNewsletterSubscribed] = useState<
    string | null
  >(null)
  const [heroIndex, setHeroIndex] = useState(0)
  const [heroPaused, setHeroPaused] = useState(false)
  const [fannedIndex, setFannedIndex] = useState(0)
  const [rail, setRail] = useState<PaymentRail>('mpesa_kes')

  // Smooth auto-cycling iPhone hero every 3.5 seconds
  useEffect(() => {
    if (heroPaused) return
    const timer = window.setInterval(() => {
      setHeroIndex((prev) => (prev + 1) % SHOWCASE_LOOKS.length)
    }, 3500)
    return () => window.clearInterval(timer)
  }, [heroPaused])

  const activeHeroLook = SHOWCASE_LOOKS[heroIndex] ?? SHOWCASE_LOOKS[0]
  const currency = rail === 'mpesa_kes' ? 'KES' : 'USD'
  const activeHeroPrice =
    rail === 'mpesa_kes'
      ? activeHeroLook.priceKes
      : activeHeroLook.priceUsdCents

  const handleClaimSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const clean = normalizeHandle(handleInput).replace(/\s+/g, '')
    if (!clean) {
      setHandleHint('Enter a handle like amara_style to claim your storefront.')
      return
    }
    setHandleHint(null)
    void navigate({
      to: '/studio/settings',
      search: { handle: clean },
    })
  }

  const handleNewsletterSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const cleanEmail = newsletterEmail.trim()
    if (!cleanEmail || !cleanEmail.includes('@')) return
    setNewsletterSubscribed(cleanEmail)
    setNewsletterEmail('')
  }

  const smoothScrollToY = (targetY: number, durationMs = 650) => {
    if (typeof window === 'undefined') return
    const clampedTarget = Math.max(
      0,
      Math.min(
        targetY,
        document.documentElement.scrollHeight - window.innerHeight,
      ),
    )

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (prefersReduced) {
      window.scrollTo(0, clampedTarget)
      return
    }

    const startY = window.scrollY
    const distance = clampedTarget - startY
    if (Math.abs(distance) < 2) return

    let rafId = 0
    let startTime: number | null = null

    const cancelOnUserScroll = () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      cleanup()
    }

    const cleanup = () => {
      window.removeEventListener('wheel', cancelOnUserScroll)
      window.removeEventListener('touchstart', cancelOnUserScroll)
      window.removeEventListener('keydown', cancelOnUserScroll)
    }

    window.addEventListener('wheel', cancelOnUserScroll, { passive: true })
    window.addEventListener('touchstart', cancelOnUserScroll, { passive: true })
    window.addEventListener('keydown', cancelOnUserScroll, { passive: true })

    const step = (now: number) => {
      if (startTime === null) startTime = now
      const elapsed = now - startTime
      const progress = Math.min(elapsed / durationMs, 1)
      // Smooth cubic ease-in-out
      const eased =
        progress < 0.5
          ? 4 * progress * progress * progress
          : 1 - Math.pow(-2 * progress + 2, 3) / 2

      window.scrollTo(0, startY + distance * eased)

      if (progress < 1) {
        rafId = window.requestAnimationFrame(step)
      } else {
        cleanup()
      }
    }

    rafId = window.requestAnimationFrame(step)
  }

  const handleScrollToTop = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()
    if (typeof window === 'undefined') return
    if (window.location.hash) {
      window.history.replaceState(null, '', '/')
    }
    smoothScrollToY(0, 680)
  }

  const handleScrollToSection =
    (sectionId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      if (typeof window === 'undefined') return
      const target = document.getElementById(sectionId)
      if (target) {
        const navOffset = 96
        const targetY =
          target.getBoundingClientRect().top + window.scrollY - navOffset
        window.history.replaceState(null, '', `/#${sectionId}`)
        smoothScrollToY(targetY, 650)
      }
    }

  return (
    <div className="min-h-screen bg-[#F7F6FA] text-[#1C1528] selection:bg-[#6D4AFF] selection:text-white">
      {/* SECTION 1: Fixed Floating Pill Navbar (always visible while scrolling) */}
      <PublicNavbar
        positioning="fixed"
        activePath="/"
        onLogoClick={handleScrollToTop}
        onHowItWorksClick={handleScrollToSection('how-it-works')}
      />

      {/* Top Radial Gradient Backdrop behind Hero */}
      <div className="w-full bg-[radial-gradient(ellipse_at_top,_rgba(109,74,255,0.08),_transparent_65%)]">
        {/* SECTION 2: Centered Hero & Auto-Cycling iPhone */}
        <section className="mx-auto max-w-7xl px-6 pt-28 pb-16 text-center sm:pt-32 sm:pb-20 lg:px-10">
          <h1 className="mx-auto max-w-3xl font-display text-[2.45rem] font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-[3.5rem] lg:text-[4rem]">
            Where video lookbooks become instant storefronts.
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-[#6B6862] sm:text-base">
            Tag garments directly on vertical video, accept M-Pesa and
            international cards, and settle payouts automatically through
            verified escrow.
          </p>

          {/* Centered White Pill Claim Input + #6D4AFF Claim Button */}
          <form
            onSubmit={handleClaimSubmit}
            className="mx-auto mt-6 max-w-[420px]"
          >
            <div className="flex items-center rounded-full border border-[#EAE7F2] bg-white p-1.5 pl-5 shadow-[0_8px_28px_rgba(28,21,40,0.06)] transition focus-within:border-[#6D4AFF]">
              <input
                id="claim-handle-input"
                data-testid="claim-handle-input"
                aria-label="Claim your handle"
                type="text"
                value={handleInput}
                onChange={(e) => {
                  setHandleInput(e.target.value)
                  if (handleHint) setHandleHint(null)
                }}
                placeholder="loomi.shop/@yourbrand"
                className="min-w-0 flex-1 bg-transparent text-[13.5px] font-medium text-[#1C1528] placeholder:text-[#9B96A6] focus:outline-none"
              />
              <button
                type="submit"
                data-testid="claim-handle-submit"
                className="shrink-0 rounded-full bg-[#6D4AFF] px-6 py-2.5 text-[13px] font-semibold text-white shadow-[0_6px_18px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE]"
              >
                Reserve Handle
              </button>
            </div>
            {handleHint && (
              <p className="mt-2 text-xs font-medium text-[#B45309]">
                {handleHint}
              </p>
            )}
          </form>

          {/* Centered Sleek iPhone Frame with Auto-Cycling Looks + Overlapping Shop Look Bar */}
          <div
            data-testid="landing-lookbook-preview"
            onMouseEnter={() => setHeroPaused(true)}
            onMouseLeave={() => setHeroPaused(false)}
            className="relative mx-auto mt-10 w-[276px] sm:w-[304px]"
          >
            <div className="relative overflow-hidden rounded-[2.9rem] border-[8px] border-[#1C1528] bg-[#1C1528] shadow-[0_28px_70px_rgba(28,21,40,0.18)]">
              {/* Dynamic Island */}
              <div className="pointer-events-none absolute left-1/2 top-2.5 z-20 h-5 w-20 -translate-x-1/2 rounded-full bg-[#1C1528]" />

              {/* Auto-Cycling 3-Look Crossfade Screen */}
              <div className="relative h-[485px] w-full overflow-hidden rounded-[2.35rem] bg-[#141413] sm:h-[525px]">
                {SHOWCASE_LOOKS.map((look, idx) => {
                  const isActive = idx === heroIndex
                  return (
                    <img
                      key={look.id}
                      src={look.imageUrl}
                      alt={look.title}
                      aria-hidden={!isActive}
                      className={`absolute inset-0 h-full w-full object-cover object-center transition-all duration-700 ease-out ${
                        isActive
                          ? 'scale-100 opacity-100'
                          : 'pointer-events-none scale-[1.03] opacity-0'
                      }`}
                    />
                  )
                })}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/45 to-transparent" />
              </div>
            </div>

            {/* Overlapping Crisp White "Shop Look · KES 4,500 · M-Pesa" Card at Bottom Edge */}
            <div className="absolute -inset-x-5 bottom-8 z-20 flex items-center justify-between gap-2.5 rounded-2xl border border-[#EAE7F2] bg-white px-4 py-3 text-left shadow-[0_14px_38px_rgba(28,21,40,0.14)] sm:-inset-x-9 sm:px-5">
              <Link
                to="/buy/$slug"
                params={{ slug: activeHeroLook.slug }}
                search={{ stylist: activeHeroLook.creatorHandle }}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] font-semibold text-[#1C1528] transition hover:text-[#6D4AFF]"
              >
                <span className="shrink-0">Shop Look</span>
                <span className="text-[#9B96A6]">·</span>
                <span className="truncate font-mono text-[13px] font-semibold text-[#1C1528]">
                  {formatMoney(activeHeroPrice, currency)}
                </span>
              </Link>

              {/* Interactive M-Pesa KES / USD Rail Toggle */}
              <div className="flex shrink-0 items-center gap-1 rounded-full bg-[#F7F6FA] p-0.5">
                <button
                  type="button"
                  aria-pressed={rail === 'mpesa_kes'}
                  onClick={() => setRail('mpesa_kes')}
                  className={`rounded-full px-2.5 py-1 text-[10.5px] font-bold tracking-tight transition ${
                    rail === 'mpesa_kes'
                      ? 'bg-[#E8F5EF] text-[#059669]'
                      : 'text-[#6B6862] hover:text-[#1C1528]'
                  }`}
                >
                  M-Pesa
                </button>
                <button
                  type="button"
                  aria-pressed={rail === 'card_usd'}
                  onClick={() => setRail('card_usd')}
                  className={`rounded-full px-2.5 py-1 text-[10.5px] font-bold tracking-tight transition ${
                    rail === 'card_usd'
                      ? 'bg-[#EEEBFA] text-[#6D4AFF]'
                      : 'text-[#6B6862] hover:text-[#1C1528]'
                  }`}
                >
                  USD
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <main className="mx-auto max-w-7xl px-6 lg:px-10">
        {/* SECTION 3: 2x2 Pastel Bento Grid (rounded-[32px]) */}
        <section className="grid gap-6 md:grid-cols-2">
          {/* Left Tall #EEEBFA Card: Social Checkout + Fanned 3-Card Interactive Carousel */}
          <RevealOnScroll delay={0} className="flex flex-col md:row-span-2">
            <article className="flex flex-1 flex-col justify-between overflow-hidden rounded-[32px] bg-[#EEEBFA] p-8 text-center sm:p-10">
            <div>
              <h2 className="font-display text-2xl font-extrabold tracking-[-0.03em] text-[#1C1528] sm:text-3xl">
                Curated Lookbooks
              </h2>
              <p className="mt-1.5 text-sm font-medium text-[#6B6862]">
                Shoppable vertical video collections built for mobile discovery.
              </p>
            </div>

            {/* Fanned 3-Card Interactive Lookbook Stack */}
            <div className="relative mx-auto my-8 flex h-[270px] w-full max-w-[440px] items-center justify-center sm:h-[300px]">
              {SHOWCASE_LOOKS.map((look, idx) => {
                const offset =
                  (idx - fannedIndex + SHOWCASE_LOOKS.length) %
                  SHOWCASE_LOOKS.length
                const isCenter = offset === 0
                const isRight = offset === 1

                const positionClasses = isCenter
                  ? 'z-20 translate-x-0 rotate-0 scale-100 opacity-100 shadow-[0_20px_44px_rgba(28,21,40,0.24)]'
                  : isRight
                    ? 'z-10 translate-x-[86px] sm:translate-x-[112px] rotate-[7deg] scale-[0.87] opacity-90 hover:opacity-100'
                    : 'z-10 -translate-x-[86px] sm:-translate-x-[112px] -rotate-[7deg] scale-[0.87] opacity-90 hover:opacity-100'

                return (
                  <div
                    key={look.id}
                    onClick={() => {
                      if (!isCenter) setFannedIndex(idx)
                    }}
                    className={`group absolute h-[250px] w-[172px] cursor-pointer overflow-hidden rounded-[24px] border-2 border-white/75 bg-[#1C1528] transition-all duration-500 ease-out sm:h-[280px] sm:w-[196px] ${positionClasses}`}
                  >
                    <img
                      src={look.imageUrl}
                      alt={look.title}
                      className="h-full w-full object-cover object-center transition duration-500 group-hover:scale-105"
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent" />
                    <div className="absolute inset-x-3.5 bottom-3.5 text-left text-white">
                      <p className="truncate font-display text-[14px] font-extrabold leading-tight">
                        {look.shortLabel}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-white/85">
                        {formatMoney(
                          rail === 'mpesa_kes'
                            ? look.priceKes
                            : look.priceUsdCents,
                          currency,
                        )}
                      </p>
                      {isCenter && (
                        <Link
                          to="/buy/$slug"
                          params={{ slug: look.slug }}
                          search={{ stylist: look.creatorHandle }}
                          className="mt-2 inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-[10.5px] font-bold text-[#1C1528] shadow-sm transition hover:bg-[#EEEBFA]"
                        >
                          <span>Quick Buy</span>
                          <UilArrowRight className="h-3 w-3" />
                        </Link>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Clickable Dot Indicators */}
            <div className="flex items-center justify-center gap-2">
              {SHOWCASE_LOOKS.map((look, idx) => {
                const active = idx === fannedIndex
                return (
                  <button
                    key={look.id}
                    type="button"
                    aria-pressed={active}
                    aria-label={`View Look ${idx + 1}: ${look.shortLabel}`}
                    onClick={() => setFannedIndex(idx)}
                    className={`h-2 rounded-full transition-all ${
                      active
                        ? 'w-5 bg-[#1C1528]'
                        : 'w-2 bg-[#1C1528]/25 hover:bg-[#1C1528]/50'
                    }`}
                  />
                )
              })}
            </div>
          </article>
          </RevealOnScroll>

          {/* Top-Right #FFFFFF Card: Escrow Protection */}
          <RevealOnScroll delay={100} className="flex">
            <article className="flex flex-1 items-center justify-between gap-6 rounded-[32px] border border-[#EAE7F2] bg-white p-8 shadow-[0_6px_24px_rgba(28,21,40,0.03)] sm:p-10">
              <div className="max-w-xs">
                <h2 className="font-display text-2xl font-extrabold leading-[1.1] tracking-[-0.03em] text-[#1C1528] sm:text-3xl">
                  Protected Escrow
                </h2>
                <p className="mt-2.5 text-sm leading-relaxed text-[#6B6862]">
                  Buyer payments are held safely until courier delivery is
                  verified.
                </p>
              </div>

              <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-full bg-[#EEEBFA]">
                <div className="flex h-20 w-20 items-center justify-center rounded-full bg-white shadow-xs">
                  <UilShieldCheck className="h-10 w-10 text-[#1C1528]" />
                </div>
              </div>
            </article>
          </RevealOnScroll>

          {/* Bottom-Right #E8F5EF Mint Card: Creator Wallet */}
          <RevealOnScroll delay={200} className="flex">
            <article className="flex flex-1 items-center justify-between gap-6 overflow-hidden rounded-[32px] bg-[#E8F5EF] p-8 sm:p-10">
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-2xl font-extrabold leading-[1.1] tracking-[-0.03em] text-[#1C1528] sm:text-3xl">
                  Automated Settlement
                </h2>
                <p className="mt-2 text-sm text-[#4C5C54]">
                  Transparent revenue splits across designers, stylists, and
                  couriers.
                </p>
                <Link
                  to="/studio"
                  className="mt-5 inline-flex items-center rounded-full bg-[#1C1528] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#2F2442]"
                >
                  Open Studio
                </Link>
              </div>

              {/* Mini White Wallet Preview */}
              <div className="w-[175px] shrink-0 rounded-2xl border border-[#D4EADF] bg-white p-3.5 shadow-[0_12px_28px_rgba(28,21,40,0.08)] sm:w-[215px]">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#6B6862]">
                  Wallet
                </p>
                <div className="mt-2 rounded-xl bg-[#1C1528] px-3 py-2.5 text-white">
                  <p className="text-[9px] text-white/65">Available Balance</p>
                  <p className="mt-0.5 font-mono text-sm font-bold">KES 6,800</p>
                </div>
                <div className="mt-2.5 space-y-1.5 text-[10.5px]">
                  <div className="flex items-center justify-between">
                    <span className="text-[#6B6862]">Pending Escrow</span>
                    <span className="font-mono font-semibold text-[#1C1528]">
                      KES 1,160
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#6B6862]">Stylist Split</span>
                    <span className="font-mono font-semibold text-[#059669]">
                      +KES 540
                    </span>
                  </div>
                </div>
              </div>
            </article>
          </RevealOnScroll>
        </section>

        {/* SECTION 4: 3-Column "How it works" */}
        <section id="how-it-works" className="scroll-mt-24 py-16 sm:py-24">
          <RevealOnScroll>
            <h2 className="text-center font-display text-3xl font-extrabold tracking-[-0.03em] text-[#1C1528] sm:text-4xl">
              Built for trust from discovery to delivery.
            </h2>
          </RevealOnScroll>

          <div className="mt-10 grid gap-6 sm:grid-cols-3">
            {[
              {
                bg: 'bg-[#EEEBFA]',
                iconBg: 'bg-[#E1DCF7]',
                icon: UilVideo,
                title: '1. Publish & Tag',
                body: 'Upload vertical lookbook clips and link verified sizing, stock counts, and pricing.',
              },
              {
                bg: 'bg-[#E3F5EC]',
                iconBg: 'bg-[#CEEBD9]',
                icon: UilMobileAndroid,
                title: '2. Direct Checkout',
                body: 'Shoppers complete orders via M-Pesa or card directly from your bio link with zero messaging friction.',
              },
              {
                bg: 'bg-[#EAE9FC]',
                iconBg: 'bg-[#D9D7F8]',
                icon: UilClock,
                title: '3. Verified Settlement',
                body: 'Funds clear automatically to your account after a 48-hour delivery inspection window.',
              },
            ].map((step, idx) => {
              const Icon = step.icon
              return (
                <RevealOnScroll
                  key={step.title}
                  delay={idx * 100}
                  className="flex"
                >
                  <article
                    className={`flex flex-1 flex-col items-center rounded-[28px] px-7 py-10 text-center ${step.bg}`}
                  >
                    <div
                      className={`flex h-16 w-16 items-center justify-center rounded-2xl ${step.iconBg} text-[#1C1528]`}
                    >
                      <Icon className="h-8 w-8" />
                    </div>
                    <h3 className="mt-6 font-display text-lg font-extrabold tracking-[-0.02em] text-[#1C1528]">
                      {step.title}
                    </h3>
                    <p className="mt-2 max-w-xs text-sm leading-relaxed text-[#5D5868]">
                      {step.body}
                    </p>
                  </article>
                </RevealOnScroll>
              )
            })}
          </div>
        </section>

        {/* SECTION 5A: For Fashion Brands (Clean White & Mint Accents) */}
        <section className="py-14">
          <RevealOnScroll>
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div className="max-w-2xl">
                <span className="inline-flex items-center rounded-full bg-[#E8F5EF] px-3.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#059669]">
                  FOR FASHION BRANDS
                </span>
                <h2 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl lg:text-[2.65rem]">
                  Direct-to-consumer infrastructure for independent labels.
                </h2>
              </div>

              <Link
                to="/auth"
                className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border border-[#EAE7F2] bg-white px-5 py-2.5 text-xs font-semibold text-[#1C1528] shadow-xs transition hover:border-[#1C1528]"
              >
                <span>Launch a Brand Store →</span>
              </Link>
            </div>
          </RevealOnScroll>

          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-3">
            {/* Card 1: Protected Inventory Holds */}
            <RevealOnScroll delay={0} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] border border-[#EAE7F2] bg-white p-7 shadow-[0_6px_24px_rgba(28,21,40,0.03)]">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F5EF] text-[#059669]">
                    <UilLock className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Protected Inventory Holds
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#6B6862]">
                    Automatically reserves the last size in stock while your
                    shopper confirms their payment—preventing double-booked
                    orders.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#EAE7F2] pt-4 text-xs font-semibold text-[#059669]">
                  5-minute automatic checkout hold
                </p>
              </article>
            </RevealOnScroll>

            {/* Card 2: Authorized Stylist Network */}
            <RevealOnScroll delay={100} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] border border-[#EAE7F2] bg-white p-7 shadow-[0_6px_24px_rgba(28,21,40,0.03)]">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F5EF] text-[#1C1528]">
                    <UilUsersAlt className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Authorized Stylist Network
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#6B6862]">
                    Opt selected garments into stylist tagging and define custom
                    10%–30% commission tiers for approved creators.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#EAE7F2] pt-4 text-xs font-semibold text-[#6B6862]">
                  Full control per piece &amp; collection
                </p>
              </article>
            </RevealOnScroll>

            {/* Card 3: Unified Multi-Currency Ledger (#E8F5EF Mint) */}
            <RevealOnScroll delay={200} className="flex">
              <article className="flex flex-1 flex-col justify-between overflow-hidden rounded-[28px] bg-[#E8F5EF] p-7">
                <div>
                  <h3 className="font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Unified Multi-Currency Ledger
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#4C5C54]">
                    Track M-Pesa, Bank, and international USD card orders with
                    clear escrow and settlement records.
                  </p>
                </div>

                {/* Embedded Brand Wallet Preview + Maasai Denim Thumbnail */}
                <div className="relative mt-7 flex items-end justify-center pt-2">
                  <div className="-mr-5 mb-1 h-28 w-24 -rotate-6 overflow-hidden rounded-2xl border-2 border-white shadow-md">
                    <img
                      src="/images/maasai-denim.jpg"
                      alt="Maasai Shuka Denim Jacket"
                      className="h-full w-full object-cover"
                    />
                  </div>

                  <div className="relative z-10 w-[220px] rounded-2xl border border-[#D4EADF] bg-white p-3.5 shadow-[0_14px_34px_rgba(28,21,40,0.1)]">
                    <p className="text-[10px] font-semibold text-[#6B6862]">
                      Brand Wallet
                    </p>
                    <div className="mt-1.5 rounded-xl bg-[#1C1528] px-3 py-2 text-white">
                      <p className="text-[9px] text-white/65">Cleared Payouts</p>
                      <p className="mt-0.5 font-mono text-sm font-bold">
                        KES 45,200
                      </p>
                    </div>
                    <div className="mt-2.5 space-y-1.5 text-[10.5px]">
                      <div className="flex items-center justify-between">
                        <span className="text-[#6B6862]">Order LM-100001</span>
                        <span className="font-mono font-semibold text-[#059669]">
                          +KES 3,510
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#6B6862]">Order LM-100003</span>
                        <span className="font-mono font-semibold text-[#059669]">
                          +$27.30
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            </RevealOnScroll>
          </div>
        </section>

        {/* SECTION 5B: For Stylists & Creators (Soft Lavender #EEEBFA Theme) */}
        <section className="py-14">
          <RevealOnScroll>
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div className="max-w-2xl">
                <span className="inline-flex items-center rounded-full bg-[#EEEBFA] px-3.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#6D4AFF]">
                  FOR STYLISTS &amp; CREATORS
                </span>
                <h2 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl lg:text-[2.65rem]">
                  Curate collections without managing stock.
                </h2>
              </div>

              <Link
                to="/auth"
                className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full bg-[#6D4AFF] px-5 py-2.5 text-xs font-semibold text-white shadow-[0_6px_18px_rgba(109,74,255,0.24)] transition hover:bg-[#5B38EE]"
              >
                <span>Start Tagging Looks →</span>
              </Link>
            </div>
          </RevealOnScroll>

          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-3">
            {/* Card 1: Zero Inventory Overhead */}
            <RevealOnScroll delay={0} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] bg-[#EEEBFA] p-7">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#1C1528] shadow-xs">
                    <UilTagAlt className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Zero Inventory Overhead
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#5D5868]">
                    Film lookbooks wearing independent labels and tag their live
                    catalog—brands handle fulfillment and courier dispatch.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#DCD6F2] pt-4 text-xs font-semibold text-[#6D4AFF]">
                  Zero stock or courier logistics
                </p>
              </article>
            </RevealOnScroll>

            {/* Card 2: Clear Creator Attribution */}
            <RevealOnScroll delay={100} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] bg-[#EEEBFA] p-7">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#1C1528] shadow-xs">
                    <UilAward className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Clear Creator Attribution
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#5D5868]">
                    Every checkout sheet displays &lsquo;Fulfilled by Brand ·
                    Styled by @you&rsquo; so shoppers know both the designer and
                    stylist behind the look.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#DCD6F2] pt-4 text-xs font-semibold text-[#5D5868]">
                  Transparent attribution on every order
                </p>
              </article>
            </RevealOnScroll>

            {/* Card 3: Transparent Split Tracking */}
            <RevealOnScroll delay={200} className="flex">
              <article className="flex flex-1 flex-col justify-between overflow-hidden rounded-[28px] border border-[#EAE7F2] bg-white p-7 shadow-[0_6px_24px_rgba(28,21,40,0.03)]">
                <div>
                  <h3 className="font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Transparent Split Tracking
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#6B6862]">
                    Monitor pending and cleared KES &amp; USD commissions as
                    orders are delivered.
                  </p>
                </div>

                {/* Embedded Stylist Splits Preview Card */}
                <div className="mt-7 flex justify-center pt-1">
                  <div className="w-full max-w-[260px] rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] p-3.5 shadow-[0_12px_30px_rgba(28,21,40,0.06)]">
                    <div className="flex items-center justify-between">
                      <p className="text-[10.5px] font-semibold text-[#6B6862]">
                        @amara · 12%–15% Commission
                      </p>
                      <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#E8F5EF] text-[#059669]">
                        <UilShieldCheck className="h-3 w-3" />
                      </span>
                    </div>
                    <div className="mt-2 rounded-xl bg-[#1C1528] px-3 py-2 text-white">
                      <p className="text-[9px] text-white/65">
                        Stylist Earnings
                      </p>
                      <p className="mt-0.5 font-mono text-sm font-bold">
                        KES 14,900
                      </p>
                    </div>
                    <div className="mt-2.5 space-y-1.5 text-[10.5px]">
                      <div className="flex items-center justify-between">
                        <span className="text-[#6B6862]">Zuri Silk Slip</span>
                        <span className="font-mono font-semibold text-[#059669]">
                          +KES 780
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#6B6862]">Maasai Denim</span>
                        <span className="font-mono font-semibold text-[#059669]">
                          +KES 540
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            </RevealOnScroll>
          </div>
        </section>

        {/* NEW SECTION 1: Social Discovery Integration */}
        <section id="integrations" className="scroll-mt-24 py-14">
          <RevealOnScroll>
            <div className="max-w-3xl">
              <span className="inline-flex items-center rounded-full bg-[#EEEBFA] px-3.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#6D4AFF]">
                SOCIAL INTEGRATION
              </span>
              <h2 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl lg:text-[2.65rem]">
                Built for the social channels you already use.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#6B6862] sm:text-base">
                Keep shoppers inside the app where you advertise. Loomi opens
                directly inside Instagram, TikTok, or WhatsApp so guests complete
                checkout in place—preventing the lost sales caused by
                app-switching and forced account sign-ups.
              </p>
            </div>
          </RevealOnScroll>

          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-3">
            {/* Card 1: Instagram Reels & Stories */}
            <RevealOnScroll delay={0} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] border border-[#EAE7F2] bg-white p-7 shadow-[0_6px_24px_rgba(28,21,40,0.03)]">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                    <UilInstagram className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    Instagram
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#6B6862]">
                    Place your Loomi link in your bio or Story stickers. Viewers
                    complete M-Pesa guest checkout directly inside
                    Instagram&apos;s browser with zero redirects or lost intent.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#EAE7F2] pt-4 text-xs font-semibold text-[#6B6862]">
                  Instagram Reels &amp; Stories
                </p>
              </article>
            </RevealOnScroll>

            {/* Card 2: TikTok Video Bios (#EEEBFA Lavender) */}
            <RevealOnScroll delay={100} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] bg-[#EEEBFA] p-7">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#1C1528] shadow-xs">
                    <UilVideo className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    TikTok
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#5D5868]">
                    Pair outfit clips with a direct{' '}
                    <span className="font-mono text-xs font-semibold text-[#1C1528]">
                      /buy
                    </span>{' '}
                    link in your bio or pinned comment so viewers purchase the
                    exact worn look immediately inside TikTok.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#DCD6F2] pt-4 text-xs font-semibold text-[#6D4AFF]">
                  TikTok Video Bios
                </p>
              </article>
            </RevealOnScroll>

            {/* Card 3: WhatsApp Status & Broadcasts */}
            <RevealOnScroll delay={200} className="flex">
              <article className="flex flex-1 flex-col justify-between rounded-[28px] border border-[#EAE7F2] bg-white p-7 shadow-[0_6px_24px_rgba(28,21,40,0.03)]">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F5EF] text-[#059669]">
                    <UilCommentCheck className="h-6 w-6" />
                  </div>
                  <h3 className="mt-6 font-display text-xl font-extrabold tracking-[-0.025em] text-[#1C1528]">
                    WhatsApp
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#6B6862]">
                    Replace manual back-and-forth price inquiries with one
                    clickable lookbook link, while buyers receive automatic SMS
                    tracking updates.
                  </p>
                </div>
                <p className="mt-8 border-t border-[#EAE7F2] pt-4 text-xs font-semibold text-[#059669]">
                  WhatsApp Status &amp; Broadcasts
                </p>
              </article>
            </RevealOnScroll>
          </div>
        </section>

        {/* NEW SECTION 2: Platform Comparison ("Why Loomi") */}
        <section className="py-14">
          <RevealOnScroll>
            <div className="max-w-3xl">
              <span className="inline-flex items-center rounded-full bg-[#E8F5EF] px-3.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#059669]">
                COMPARISON
              </span>
              <h2 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl lg:text-[2.65rem]">
                How Loomi compares to manual DM selling.
              </h2>
            </div>
          </RevealOnScroll>

          <RevealOnScroll delay={100}>
            <div className="mt-8 overflow-x-auto rounded-[32px] border border-[#EAE7F2] bg-white p-6 shadow-[0_6px_24px_rgba(28,21,40,0.03)] sm:p-10">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[#EAE7F2]">
                  <th className="pb-4 pr-6 text-[11px] font-bold uppercase tracking-[0.14em] text-[#6B6862]">
                    Feature
                  </th>
                  <th className="pb-4 pr-6 text-[11px] font-bold uppercase tracking-[0.14em] text-[#6B6862]">
                    Manual DMs &amp; Static Links
                  </th>
                  <th className="pb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-[#059669]">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F5EF] px-3 py-1 text-[#059669]">
                      <UilShieldCheck className="h-3.5 w-3.5" />
                      <span>Loomi Storefront</span>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE7F2] text-sm">
                {[
                  {
                    feature: 'Drop-Off & Conversion',
                    manual:
                      'High drop-off from leaving the app, DM delays, or forced sign-ups',
                    loomi:
                      'Zero app-switching—guests buy directly inside Instagram or TikTok',
                  },
                  {
                    feature: 'Checkout Flow',
                    manual: "Manual 'Price?' replies & Till number typos",
                    loomi: 'Direct M-Pesa STK Push & Card',
                  },
                  {
                    feature: 'Buyer Trust',
                    manual: 'Upfront transfer with no protection',
                    loomi: '48-hour delivery escrow protection',
                  },
                  {
                    feature: 'Stock Management',
                    manual: 'Manual size checks & overselling risk',
                    loomi: 'Real-time size holds during checkout',
                  },
                  {
                    feature: 'Stylist Splits',
                    manual: 'Manual bank transfers & tracking',
                    loomi: 'Automated brand & stylist payouts',
                  },
                  {
                    feature: 'Order Tracking',
                    manual: 'Chasing riders & payment screenshots',
                    loomi: 'Automated locker dispatch & SMS link',
                  },
                ].map((row) => (
                  <tr
                    key={row.feature}
                    className="transition hover:bg-[#F7F6FA]/60"
                  >
                    <td className="py-4 pr-6 font-display font-bold text-[#1C1528]">
                      {row.feature}
                    </td>
                    <td className="py-4 pr-6 text-[#6B6862]">{row.manual}</td>
                    <td className="py-4">
                      <span className="inline-flex items-start gap-2 rounded-2xl bg-[#E8F5EF]/75 px-3.5 py-2 font-semibold text-[#1C1528]">
                        <UilCheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
                        <span>{row.loomi}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </RevealOnScroll>
        </section>
      </main>

      {/* SECTION 5B: Full-Bleed Edge-to-Edge Testimonial Marquee */}
      <RevealOnScroll>
        <section className="marquee-wrap w-full overflow-hidden py-16">
        <div className="animate-marquee gap-6 px-6">
          {[
            ...TESTIMONIALS,
            ...TESTIMONIALS,
            ...TESTIMONIALS,
            ...TESTIMONIALS,
          ].map((item, idx) => (
            <article
              key={`${item.id}-${idx}`}
              className="flex w-[310px] shrink-0 flex-col justify-between rounded-[24px] border border-[#EAE7F2] bg-white p-6 shadow-[0_6px_24px_rgba(28,21,40,0.04)] sm:w-[340px]"
            >
              <div>
                <span
                  aria-hidden="true"
                  className="block font-display text-3xl font-extrabold leading-none text-[#DCD6F7]"
                >
                  &ldquo;
                </span>
                <p className="mt-2 text-sm leading-relaxed text-[#1C1528]">
                  {item.quote}
                </p>
              </div>

              <div className="mt-5 flex items-center gap-3 pt-2">
                <img
                  src={item.avatar}
                  alt={item.name}
                  className="h-9 w-9 rounded-full object-cover ring-2 ring-[#EEEBFA]"
                />
                <div className="leading-tight">
                  <p className="text-xs font-bold text-[#1C1528]">
                    {item.name}
                  </p>
                  <p className="text-[11px] text-[#6B6862]">{item.location}</p>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
      </RevealOnScroll>

      {/* SECTION 6: Soft Pastel Gradient Final CTA + Centered Rounded Dark Footer */}
      <div className="mx-auto max-w-7xl px-6 pb-12 lg:px-10">
        <RevealOnScroll>
          <section className="rounded-[32px] bg-gradient-to-br from-[#FBF2E6] via-[#F4ECFA] to-[#E6E2FA] px-6 py-16 text-center sm:px-12 lg:py-20">
            <h2 className="mx-auto max-w-xl font-display text-3xl font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528] sm:text-5xl">
              Launch your Loomi storefront.
            </h2>
            <div className="mt-7">
              <Link
                to="/auth"
                className="inline-flex items-center gap-2 rounded-full bg-[#6D4AFF] px-8 py-3.5 text-sm font-semibold text-white shadow-[0_10px_28px_rgba(109,74,255,0.3)] transition hover:bg-[#5B38EE]"
              >
                <span>Reserve Your Handle</span>
                <UilArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </section>
        </RevealOnScroll>

        {/* Centered Rounded Dark Footer (#1C1528) — Phantom-Style Expanded Layout */}
        <footer
          data-testid="landing-footer"
          className="mt-6 rounded-[28px] bg-[#1C1528] px-6 py-10 text-white sm:px-10 sm:py-12"
        >
          <div className="mx-auto max-w-7xl">
            <div className="grid gap-10 lg:grid-cols-12">
              {/* Left Column: Existing Loomi Wordmark (top-left) + Copyright (bottom-left on desktop) */}
              <RevealOnScroll
                delay={0}
                className="flex flex-col justify-between gap-6 lg:col-span-4"
              >
                <div>
                  <Link
                    to="/"
                    aria-label="Loomi Home"
                    onClick={handleScrollToTop}
                    className="inline-flex items-center transition hover:opacity-80"
                  >
                    <LoomiWordmark
                      className="h-6 w-auto object-contain brightness-0 invert"
                      fallbackClassName="font-display text-xl font-extrabold tracking-[-0.03em] text-white"
                    />
                  </Link>
                </div>

                <p className="hidden font-mono text-[11px] text-white/55 lg:block">
                  &copy; {new Date().getFullYear()} Loomi · loomi.shop
                </p>
              </RevealOnScroll>

              {/* Right Column (2/3 width on desktop): Newsletter Box + 4-Column Link Grid */}
              <div className="flex flex-col gap-10 lg:col-span-8">
                {/* Top: Newsletter Signup Box */}
                <RevealOnScroll delay={80}>
                  <form
                    onSubmit={handleNewsletterSubmit}
                    data-testid="footer-newsletter-form"
                    className="rounded-[24px] border border-white/10 bg-white/[0.04] p-5 sm:p-6"
                  >
                    <label htmlFor="footer-newsletter-email" className="sr-only">
                      Enter your email
                    </label>
                    <input
                      id="footer-newsletter-email"
                      type="email"
                      required
                      value={newsletterEmail}
                      onChange={(e) => {
                        setNewsletterEmail(e.target.value)
                        if (newsletterSubscribed) setNewsletterSubscribed(null)
                      }}
                      placeholder="Enter your email"
                      className="w-full bg-transparent text-lg font-medium text-white placeholder:text-white/45 focus:outline-none sm:text-2xl"
                    />

                    <div className="mt-5 flex flex-col items-start justify-between gap-4 border-t border-white/10 pt-4 sm:flex-row sm:items-center">
                      <p className="text-xs leading-relaxed text-white/75">
                        Get updates on Loomi lookbooks, M-Pesa checkout, and
                        store sync.
                      </p>
                      <button
                        type="submit"
                        data-testid="footer-newsletter-submit"
                        className="shrink-0 rounded-full bg-white px-5 py-2 text-xs font-semibold text-[#1C1528] transition hover:bg-white/90"
                      >
                        Sign up
                      </button>
                    </div>

                    {newsletterSubscribed && (
                      <p
                        role="status"
                        data-testid="footer-newsletter-status"
                        className="mt-3 flex items-center gap-1.5 text-xs font-medium text-white/90"
                      >
                        <UilCheckCircle className="h-4 w-4 shrink-0 text-white" />
                        <span>
                          Thanks! Updates will be sent to {newsletterSubscribed}
                          .
                        </span>
                      </p>
                    )}
                  </form>
                </RevealOnScroll>

                {/* Bottom: 4-Column Link Grid (2x2 on mobile, 4 columns on desktop) */}
                <nav
                  aria-label="Footer navigation"
                  className="grid grid-cols-2 gap-8 sm:grid-cols-4"
                >
                  {/* Column 1: Product */}
                  <RevealOnScroll delay={0}>
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                      Product
                    </h3>
                    <ul className="mt-3.5 space-y-2.5 text-xs font-medium text-white/75">
                      <li>
                        <a
                          href="/#how-it-works"
                          onClick={handleScrollToSection('how-it-works')}
                          className="transition hover:text-white"
                        >
                          How It Works
                        </a>
                      </li>
                      <li>
                        <a
                          href="/#integrations"
                          onClick={handleScrollToSection('integrations')}
                          className="transition hover:text-white"
                        >
                          Store Sync
                        </a>
                      </li>
                      <li>
                        <Link
                          to="/track"
                          className="transition hover:text-white"
                        >
                          Track Order
                        </Link>
                      </li>
                      <li>
                        <Link
                          to="/auth"
                          className="transition hover:text-white"
                        >
                          Sign In
                        </Link>
                      </li>
                    </ul>
                  </RevealOnScroll>

                  {/* Column 2: Resources */}
                  <RevealOnScroll delay={80}>
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                      Resources
                    </h3>
                    <ul className="mt-3.5 space-y-2.5 text-xs font-medium text-white/75">
                      <li>
                        <a
                          href="/#integrations"
                          onClick={handleScrollToSection('integrations')}
                          className="transition hover:text-white"
                        >
                          Shopify Bridge
                        </a>
                      </li>
                      <li>
                        <a
                          href="/#integrations"
                          onClick={handleScrollToSection('integrations')}
                          className="transition hover:text-white"
                        >
                          WooCommerce Sync
                        </a>
                      </li>
                      <li>
                        <a
                          href="/#how-it-works"
                          onClick={handleScrollToSection('how-it-works')}
                          className="transition hover:text-white"
                        >
                          M-Pesa Checkout
                        </a>
                      </li>
                      <li>
                        <a
                          href="mailto:hello@loomi.shop"
                          className="transition hover:text-white"
                        >
                          Support
                        </a>
                      </li>
                    </ul>
                  </RevealOnScroll>

                  {/* Column 3: Company */}
                  <RevealOnScroll delay={160}>
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                      Company
                    </h3>
                    <ul className="mt-3.5 space-y-2.5 text-xs font-medium text-white/75">
                      <li>
                        <a
                          href="/#how-it-works"
                          onClick={handleScrollToSection('how-it-works')}
                          className="transition hover:text-white"
                        >
                          About
                        </a>
                      </li>
                      <li>
                        <a
                          href="/privacy"
                          className="transition hover:text-white"
                        >
                          Privacy Policy
                        </a>
                      </li>
                      <li>
                        <a
                          href="/terms"
                          className="transition hover:text-white"
                        >
                          Terms
                        </a>
                      </li>
                      <li>
                        <a
                          href="mailto:hello@loomi.shop"
                          className="transition hover:text-white"
                        >
                          Contact
                        </a>
                      </li>
                    </ul>
                  </RevealOnScroll>

                  {/* Column 4: Socials */}
                  <RevealOnScroll delay={240}>
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                      Socials
                    </h3>
                    <ul className="mt-3.5 space-y-2.5 text-xs font-medium text-white/75">
                      <li>
                        <a
                          href="https://x.com/loomishop"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 transition hover:text-white"
                        >
                          <UilTwitter className="h-3.5 w-3.5 shrink-0" />
                          <span>X.com</span>
                        </a>
                      </li>
                      <li>
                        <a
                          href="https://instagram.com/loomishop"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 transition hover:text-white"
                        >
                          <UilInstagram className="h-3.5 w-3.5 shrink-0" />
                          <span>Instagram</span>
                        </a>
                      </li>
                      <li>
                        <a
                          href="https://tiktok.com/@loomishop"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 transition hover:text-white"
                        >
                          <UilMusicNote className="h-3.5 w-3.5 shrink-0" />
                          <span>TikTok</span>
                        </a>
                      </li>
                      <li>
                        <a
                          href="https://linkedin.com/company/loomi-shop"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 transition hover:text-white"
                        >
                          <UilLinkedin className="h-3.5 w-3.5 shrink-0" />
                          <span>LinkedIn</span>
                        </a>
                      </li>
                    </ul>
                  </RevealOnScroll>
                </nav>
              </div>
            </div>

            {/* Mobile Copyright */}
            <p className="mt-8 border-t border-white/10 pt-5 font-mono text-[11px] text-white/55 lg:hidden">
              &copy; {new Date().getFullYear()} Loomi · loomi.shop
            </p>
          </div>
        </footer>
      </div>
    </div>
  )
}
