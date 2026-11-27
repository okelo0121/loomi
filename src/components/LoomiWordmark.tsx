import { useState } from 'react'

export interface LoomiWordmarkProps {
  className?: string
  fallbackClassName?: string
}

export function LoomiWordmark({
  className = 'h-7 w-auto object-contain',
  fallbackClassName = 'font-display text-2xl font-extrabold leading-none tracking-[-0.035em] text-[#141413]',
}: LoomiWordmarkProps) {
  const [imgFailed, setImgFailed] = useState(false)

  if (imgFailed) {
    return <span className={fallbackClassName}>Loomi</span>
  }

  return (
    <img
      src="/images/loomi-wordmark.png"
      alt="Loomi"
      onError={() => setImgFailed(true)}
      className={className}
    />
  )
}
