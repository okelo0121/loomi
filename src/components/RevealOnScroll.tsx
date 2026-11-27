import { useEffect, useRef, useState, type ReactNode } from 'react'

export interface RevealOnScrollProps {
  children: ReactNode
  /** Optional stagger delay in milliseconds (e.g. 0, 100, 200) */
  delay?: number
  /** Alias for delay in milliseconds */
  delayMs?: number
  className?: string
}

export function RevealOnScroll({
  children,
  delay,
  delayMs,
  className = '',
}: RevealOnScrollProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (prefersReduced || typeof IntersectionObserver === 'undefined') {
      setReducedMotion(prefersReduced)
      setVisible(true)
      return
    }

    const node = ref.current
    if (!node) {
      setVisible(true)
      return
    }

    let revealed = false
    const reveal = () => {
      if (revealed) return
      revealed = true
      setVisible(true)
      observer.disconnect()
      window.removeEventListener('scroll', onScrollCheck)
    }

    const checkViewportPosition = () => {
      const rect = node.getBoundingClientRect()
      // Reveal if already above the fold, scrolled past, or intersecting the reveal threshold
      const triggerY = window.innerHeight - 40
      const visibleHeight = Math.min(rect.bottom, triggerY) - Math.max(rect.top, 0)
      const ratio = rect.height > 0 ? visibleHeight / rect.height : 1
      if (rect.bottom <= triggerY || ratio >= 0.12) {
        reveal()
      }
    }

    const onScrollCheck = () => {
      checkViewportPosition()
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting ||
            entry.boundingClientRect.bottom <= window.innerHeight - 40
          ) {
            reveal()
            break
          }
        }
      },
      {
        threshold: 0.12,
        rootMargin: '0px 0px -40px 0px',
      },
    )

    checkViewportPosition()
    if (!revealed) {
      observer.observe(node)
      window.addEventListener('scroll', onScrollCheck, { passive: true })
    }

    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', onScrollCheck)
    }
  }, [])

  const resolvedDelay = delayMs ?? delay ?? 0

  return (
    <div
      ref={ref}
      data-reveal-scroll="true"
      data-reveal-visible={visible ? 'true' : 'false'}
      style={
        !reducedMotion && resolvedDelay > 0
          ? { transitionDelay: `${resolvedDelay}ms` }
          : undefined
      }
      className={
        reducedMotion
          ? `opacity-100 translate-y-0 ${className}`.trim()
          : `transition-all duration-700 ease-out will-change-[opacity,transform] ${
              visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6'
            } ${className}`.trim()
      }
    >
      {children}
    </div>
  )
}
