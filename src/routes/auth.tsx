import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useCallback } from 'react'
import { CreatorAuthExperience } from '@/components/CreatorAuthExperience'
import { getAuthSessionStatusFn } from '@/server/session'

interface AuthSearchParams {
  handle?: string
  redirect?: string
  error?: string
}

const ALLOWED_REDIRECTS = new Set([
  '/studio',
  '/studio/upload',
  '/studio/settings',
])

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  google_cancelled:
    'Google sign-in was cancelled. Please try again or use Phone OTP.',
  invalid_state:
    'Your sign-in session expired. Please click Continue with Google again.',
  google_failed:
    'Could not complete Google sign-in. Please retry or use Phone OTP.',
}

export const Route = createFileRoute('/auth')({
  validateSearch: (search: Record<string, unknown>): AuthSearchParams => ({
    handle:
      typeof search.handle === 'string' && search.handle.trim().length > 0
        ? search.handle.trim().replace(/^@+/, '').toLowerCase()
        : undefined,
    redirect:
      typeof search.redirect === 'string' &&
      ALLOWED_REDIRECTS.has(search.redirect.trim())
        ? search.redirect.trim()
        : undefined,
    error:
      typeof search.error === 'string' && search.error.trim().length > 0
        ? search.error.trim()
        : undefined,
  }),
  beforeLoad: async () => {
    const status = await getAuthSessionStatusFn()
    if (status.authenticated) {
      throw redirect({ to: '/studio' })
    }
    return {
      googleOAuthEnabled: status.googleOAuthEnabled,
    }
  },
  head: () => ({
    meta: [{ title: 'Sign in or Create Storefront — Loomi' }],
  }),
  component: CreatorAuthPage,
})

function CreatorAuthPage() {
  const search = Route.useSearch()
  const { googleOAuthEnabled } = Route.useRouteContext()
  const navigate = useNavigate()

  const navigateAfterAuth = useCallback(
    (isHandleClaimed?: boolean) => {
      if (search.handle) {
        void navigate({
          to: '/studio/settings',
          search: { handle: search.handle },
          replace: true,
        })
        return
      }

      if (!isHandleClaimed) {
        void navigate({
          to: '/studio/settings',
          replace: true,
        })
        return
      }

      if (search.redirect === '/studio/upload') {
        void navigate({ to: '/studio/upload', replace: true })
        return
      }

      if (search.redirect === '/studio/settings') {
        void navigate({ to: '/studio/settings', replace: true })
        return
      }

      void navigate({ to: '/studio', replace: true })
    },
    [navigate, search.handle, search.redirect],
  )

  const initialError = search.error
    ? (AUTH_ERROR_MESSAGES[search.error] ??
      'Sign-in could not be completed. Please try again.')
    : null

  return (
    <CreatorAuthExperience
      handle={search.handle}
      redirect={search.redirect}
      initialError={initialError}
      googleOAuthEnabled={googleOAuthEnabled}
      onAuthenticated={(result) => navigateAfterAuth(result?.isHandleClaimed)}
    />
  )
}
