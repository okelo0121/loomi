/**
 * Sparingly used custom editorial SVG illustrations (Icons8 / IconScout line-art aesthetic).
 * Used ONLY in three places across Loomi:
 * 1. Escrow Protection badge on CheckoutSheet
 * 2. Empty-state video upload card in /studio/upload
 * 3. 3-step editorial flow on the landing page (/)
 */

export function EscrowProtectionBadgeSvg({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <rect x="2" y="2" width="36" height="36" rx="12" fill="#ECFDF5" stroke="#A7F3D0" strokeWidth="1.25" />
      <path
        d="M20 9.5L11.5 13V19.6C11.5 25.1 15.1 29.9 20 31.5C24.9 29.9 28.5 25.1 28.5 19.6V13L20 9.5Z"
        fill="#FFFFFF"
        stroke="#059669"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M16.25 20.2L18.85 22.8L24 17.4"
        stroke="#059669"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function UploadReelEmptySvg({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 80 80"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      {/* Subtle alabaster backdrop */}
      <rect x="18" y="8" width="38" height="62" rx="9" fill="#F3F1EC" stroke="#E5E2DC" strokeWidth="1.5" />
      {/* 9:16 vertical phone frame */}
      <rect x="23" y="13" width="28" height="52" rx="6" fill="#FFFFFF" stroke="#141413" strokeWidth="1.5" />
      {/* Play triangle */}
      <path
        d="M34.5 34.5L42.5 39L34.5 43.5V34.5Z"
        fill="#F3F1EC"
        stroke="#141413"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      {/* Bottom Shop Look pill */}
      <rect x="27" y="54" width="20" height="5.5" rx="2.75" fill="#141413" />
      {/* Floating fashion tag badge */}
      <g transform="translate(46 22)">
        <rect x="0" y="0" width="24" height="24" rx="8" fill="#FFFFFF" stroke="#141413" strokeWidth="1.5" />
        <path
          d="M12 16V8M12 8L8.8 11.2M12 8L15.2 11.2"
          stroke="#141413"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  )
}

export function LandingStepSvg({
  step,
  className = 'h-12 w-12',
}: {
  step: 1 | 2 | 3
  className?: string
}) {
  if (step === 1) {
    // Film & Tag vertical lookbook
    return (
      <svg
        viewBox="0 0 56 56"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className={className}
      >
        <rect x="4" y="4" width="48" height="48" rx="14" fill="#F3F1EC" />
        <rect x="15" y="11" width="20" height="34" rx="4.5" fill="#FFFFFF" stroke="#141413" strokeWidth="1.5" />
        <path d="M23 24.5L28.5 28L23 31.5V24.5Z" fill="#141413" />
        <circle cx="38" cy="19" r="7" fill="#FFFFFF" stroke="#141413" strokeWidth="1.5" />
        <path d="M35.5 19H40.5M38 16.5V21.5" stroke="#141413" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }

  if (step === 2) {
    // 15-Second M-Pesa / Card Checkout Sheet
    return (
      <svg
        viewBox="0 0 56 56"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className={className}
      >
        <rect x="4" y="4" width="48" height="48" rx="14" fill="#F3F1EC" />
        <rect x="13" y="13" width="30" height="30" rx="6" fill="#FFFFFF" stroke="#141413" strokeWidth="1.5" />
        <path d="M22 18.5H34" stroke="#6B6862" strokeWidth="1.5" strokeLinecap="round" />
        <rect x="18" y="23.5" width="20" height="5" rx="2.5" fill="#F3F1EC" stroke="#E5E2DC" strokeWidth="1.2" />
        <rect x="18" y="32" width="20" height="6" rx="3" fill="#059669" />
        <path d="M25.5 35L27.2 36.7L30.8 33.3" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }

  // Step 3: 48h Escrow & Automated Brand/Stylist Splits
  return (
    <svg
      viewBox="0 0 56 56"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <rect x="4" y="4" width="48" height="48" rx="14" fill="#F3F1EC" />
      <path
        d="M28 12L16.5 16.5V25.2C16.5 32.5 21.3 38.9 28 41.2C34.7 38.9 39.5 32.5 39.5 25.2V16.5L28 12Z"
        fill="#FFFFFF"
        stroke="#141413"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M23.5 26.8L26.6 29.9L32.8 23.4"
        stroke="#059669"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
