import Hls from 'hls.js'
import { useEffect, useRef, useState } from 'react'
import {
  UilPause,
  UilPlay,
  UilShieldCheck,
  UilShoppingBag,
  UilVolumeMute,
  UilVolumeUp,
} from '@/components/Icons'
import {
  formatMoney,
  getCreatorInitials,
  type LookbookCreator,
  type LookbookVideoItem,
} from '@/lib/lookbook-helpers'

export interface VideoLookbookProps {
  creator: LookbookCreator
  videos: LookbookVideoItem[]
  onOpenShopLook: (video: LookbookVideoItem) => void
  activeVideoId?: string
}

interface CreatorAvatarProps {
  creator: LookbookCreator
}

function CreatorAvatar({ creator }: CreatorAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false)
  const initials = getCreatorInitials(creator.handle)

  if (!creator.avatar_url || imgFailed) {
    return (
      <div
        aria-label={`@${creator.handle} avatar`}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/30 bg-[#141413] font-display text-xs font-extrabold tracking-wider text-white shadow-md"
      >
        {initials}
      </div>
    )
  }

  return (
    <img
      src={creator.avatar_url}
      alt={`@${creator.handle} avatar`}
      onError={() => setImgFailed(true)}
      className="h-10 w-10 shrink-0 rounded-full border border-white/35 object-cover shadow-md"
    />
  )
}

interface LookbookSlideProps {
  creator: LookbookCreator
  video: LookbookVideoItem
  index: number
  totalCount: number
  isActive: boolean
  isMuted: boolean
  onToggleMute: () => void
  onVisible: (videoId: string) => void
  onOpenShopLook: (video: LookbookVideoItem) => void
}

function LookbookSlide({
  creator,
  video,
  index,
  totalCount,
  isActive,
  isMuted,
  onToggleMute,
  onVisible,
  onOpenShopLook,
}: LookbookSlideProps) {
  const slideRef = useRef<HTMLElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [isPaused, setIsPaused] = useState(false)
  const [streamFallback, setStreamFallback] = useState(false)

  const posterUrl =
    video.tags.find((t) => Boolean(t.image_url))?.image_url ?? undefined

  // Track visibility inside the vertical snap container
  useEffect(() => {
    const node = slideRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            onVisible(video.id)
          }
        }
      },
      { threshold: [0.6] },
    )

    observer.observe(node)
    return () => observer.disconnect()
  }, [video.id, onVisible])

  // Attach HLS stream via hls.js or native HLS support
  useEffect(() => {
    const el = videoRef.current
    if (!el) return

    setStreamFallback(false)
    let hls: Hls | null = null
    const isHlsSource = video.hls_url.toLowerCase().includes('.m3u8')

    if (isHlsSource && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      })
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setStreamFallback(true)
        }
      })
      hls.loadSource(video.hls_url)
      hls.attachMedia(el)
    } else if (
      isHlsSource &&
      typeof el.canPlayType === 'function' &&
      el.canPlayType('application/vnd.apple.mpegurl') !== ''
    ) {
      el.src = video.hls_url
    } else {
      el.src = video.hls_url
    }

    return () => {
      if (hls) {
        hls.destroy()
      }
    }
  }, [video.hls_url])

  // Keep muted state synchronized on the DOM video element
  useEffect(() => {
    const el = videoRef.current
    if (el) {
      el.muted = isMuted
    }
  }, [isMuted])

  // Play active slide, pause off-screen slides
  useEffect(() => {
    const el = videoRef.current
    if (!el) return

    if (isActive && !isPaused) {
      const playPromise = el.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // In-app WebViews or headless tests may block unmuted/autoplay
        })
      }
    } else {
      el.pause()
    }
  }, [isActive, isPaused])

  const handleTogglePlayPause = () => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      setIsPaused(false)
      const p = el.play()
      if (p && typeof p.catch === 'function') {
        p.catch(() => {})
      }
    } else {
      el.pause()
      setIsPaused(true)
    }
  }

  const tagCount = video.tags.length

  return (
    <section
      ref={slideRef}
      data-testid={`lookbook-slide-${video.id}`}
      data-video-active={isActive ? 'true' : 'false'}
      className="relative flex h-[100dvh] w-full shrink-0 snap-start snap-always items-center justify-center overflow-hidden bg-[#09090B]"
    >
      {/* 9:16 Full-Bleed Vertical Media Surface */}
      <div className="relative aspect-[9/16] h-full w-full overflow-hidden bg-[#09090B]">
        {posterUrl && (
          <img
            src={posterUrl}
            alt={video.caption || `@${creator.handle} look`}
            className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
              streamFallback ? 'opacity-100' : 'opacity-45'
            }`}
          />
        )}

        <video
          ref={videoRef}
          playsInline
          {...({
            'webkit-playsinline': 'true',
            'x5-playsinline': 'true',
          } as Record<string, string>)}
          muted={isMuted}
          loop
          autoPlay
          preload="metadata"
          poster={posterUrl}
          onError={() => setStreamFallback(true)}
          onClick={handleTogglePlayPause}
          aria-label={video.caption || `Lookbook video by @${creator.handle}`}
          className="relative z-10 h-full w-full cursor-pointer object-cover"
        />

        {/* Fallback overlay when HLS/stream cannot load offline or in sandbox */}
        {streamFallback && (
          <button
            type="button"
            onClick={handleTogglePlayPause}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-gradient-to-b from-black/25 via-transparent to-black/75 px-6 text-center"
          >
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-white/25 bg-black/45 backdrop-blur-md">
              <UilPlay className="h-5 w-5 text-white" />
            </div>
            <span className="rounded-full bg-black/55 px-3.5 py-1 text-xs font-medium text-white/90 backdrop-blur-md">
              Look preview ready · Tap Shop Look below
            </span>
          </button>
        )}

        {/* Tap-to-pause indicator */}
        {isPaused && !streamFallback && (
          <button
            type="button"
            aria-label="Resume video"
            onClick={handleTogglePlayPause}
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/20"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full border border-white/30 bg-black/50 text-white backdrop-blur-md">
              <UilPlay className="ml-0.5 h-6 w-6" />
            </span>
          </button>
        )}

        {/* Ultra-Clean Editorial Gradient Scrims */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-32 bg-gradient-to-b from-[#09090B]/70 via-[#09090B]/25 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-60 bg-gradient-to-t from-[#09090B]/88 via-[#09090B]/40 to-transparent" />

        {/* Creator Header Overlay */}
        <header className="absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-3 px-4 pt-4">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <CreatorAvatar creator={creator} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold tracking-tight text-white drop-shadow">
                  @{creator.handle}
                </span>
                <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-white/90 backdrop-blur-md">
                  {creator.role === 'both' ? 'Brand & Stylist' : creator.role}
                </span>
              </div>
              {creator.fit_note && (
                <p
                  data-testid="creator-fit-note"
                  className="mt-1 inline-flex max-w-full items-center rounded-full bg-black/45 px-2.5 py-0.5 text-[11px] leading-snug text-white/90 backdrop-blur-md"
                >
                  <span className="truncate">{creator.fit_note}</span>
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {totalCount > 1 && (
              <span className="rounded-full bg-black/45 px-2.5 py-1 font-mono text-[11px] font-medium text-white/90 backdrop-blur-md">
                {index + 1}/{totalCount}
              </span>
            )}
            <button
              type="button"
              onClick={handleTogglePlayPause}
              aria-label={isPaused ? 'Play video' : 'Pause video'}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md transition hover:bg-black/65"
            >
              {isPaused ? (
                <UilPlay className="h-4 w-4" />
              ) : (
                <UilPause className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={isMuted ? 'Unmute video' : 'Mute video'}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md transition hover:bg-black/65"
            >
              {isMuted ? (
                <UilVolumeMute className="h-4 w-4" />
              ) : (
                <UilVolumeUp className="h-4 w-4" />
              )}
            </button>
          </div>
        </header>

        {/* Bottom Caption, Tagged Preview Chips & Crisp White Floating Shop Look Pill */}
        <div className="absolute inset-x-0 bottom-0 z-30 flex flex-col gap-3 px-4 pb-6">
          {video.tags.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-0.5 no-scrollbar">
              {video.tags.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => onOpenShopLook(video)}
                  className="flex shrink-0 items-center gap-2.5 rounded-2xl bg-white/95 px-2.5 py-2 text-left text-[#141413] shadow-lg backdrop-blur-md transition hover:bg-white"
                >
                  {tag.image_url && (
                    <img
                      src={tag.image_url}
                      alt={tag.title}
                      className="h-9 w-9 rounded-xl object-cover"
                    />
                  )}
                  <div className="min-w-0 pr-1">
                    <p className="max-w-[140px] truncate text-xs font-semibold text-[#141413]">
                      {tag.title}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] font-medium text-[#6B6862]">
                      {formatMoney(tag.price_kes, 'KES')}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {video.caption && (
            <p className="line-clamp-2 text-[13.5px] leading-snug text-white/95 drop-shadow">
              {video.caption}
            </p>
          )}

          <div className="flex items-center justify-between gap-3 pt-0.5">
            <button
              type="button"
              disabled={tagCount === 0}
              onClick={() => {
                if (tagCount > 0) onOpenShopLook(video)
              }}
              data-testid="shop-look-pill"
              className="flex w-full items-center justify-center gap-2.5 rounded-full bg-white px-5 py-3.5 text-sm font-semibold text-[#141413] shadow-[0_14px_34px_rgba(0,0,0,0.45)] transition active:scale-[0.98] hover:bg-[#FAF9F6] disabled:cursor-not-allowed disabled:bg-white/20 disabled:text-white/60"
            >
              <UilShoppingBag className="h-4 w-4 shrink-0" />
              <span>{tagCount > 0 ? 'Shop Look' : 'No items tagged yet'}</span>
              {tagCount > 0 && (
                <span className="rounded-full bg-[#141413] px-2.5 py-0.5 font-mono text-[11px] font-medium text-white">
                  {tagCount} {tagCount === 1 ? 'item' : 'items'}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

export function VideoLookbook({
  creator,
  videos,
  onOpenShopLook,
  activeVideoId,
}: VideoLookbookProps) {
  const [visibleVideoId, setVisibleVideoId] = useState<string>(
    activeVideoId ?? videos[0]?.id ?? '',
  )
  const [isMuted, setIsMuted] = useState(true)

  useEffect(() => {
    if (activeVideoId) {
      setVisibleVideoId(activeVideoId)
    } else if (videos[0]?.id) {
      setVisibleVideoId((prev) =>
        videos.some((v) => v.id === prev) ? prev : videos[0].id,
      )
    }
  }, [activeVideoId, videos])

  if (videos.length === 0) {
    return (
      <div
        data-testid="lookbook-empty-state"
        className="mx-auto flex h-[100dvh] w-full max-w-[430px] aspect-[9/16] flex-col items-center justify-between overflow-hidden bg-[#09090B] px-6 py-8 text-center text-white"
      >
        <div className="flex w-full items-center gap-3 text-left">
          <CreatorAvatar creator={creator} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-white">
                @{creator.handle}
              </span>
              <span className="rounded-full bg-white/12 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-white/85">
                {creator.role === 'both' ? 'Brand & Stylist' : creator.role}
              </span>
            </div>
            {creator.fit_note && (
              <p className="mt-1 text-xs text-white/70">{creator.fit_note}</p>
            )}
          </div>
        </div>

        <div className="max-w-xs rounded-3xl border border-white/12 bg-white/[0.06] p-7 backdrop-blur-md">
          <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-white">
            <UilShoppingBag className="h-5 w-5" />
          </div>
          <h1 className="font-display text-xl font-extrabold leading-[1.05] tracking-[-0.035em] text-white">
            No lookbook reels yet
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-white/65">
            @{creator.handle} hasn&apos;t tagged any vertical video drops yet.
            Check back soon for 15-second M-Pesa checkouts.
          </p>
        </div>

        <p className="inline-flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-white/50">
          <UilShieldCheck className="h-3.5 w-3.5 text-[#059669]" />
          <span>Powered by Loomi Escrow</span>
        </p>
      </div>
    )
  }

  return (
    <div
      data-testid="video-lookbook-feed"
      className="mx-auto h-[100dvh] w-full max-w-[430px] snap-y snap-mandatory overflow-y-auto bg-[#09090B] no-scrollbar"
    >
      {videos.map((video, index) => (
        <LookbookSlide
          key={video.id}
          creator={creator}
          video={video}
          index={index}
          totalCount={videos.length}
          isActive={visibleVideoId === video.id}
          isMuted={isMuted}
          onToggleMute={() => setIsMuted((prev) => !prev)}
          onVisible={setVisibleVideoId}
          onOpenShopLook={onOpenShopLook}
        />
      ))}
    </div>
  )
}
