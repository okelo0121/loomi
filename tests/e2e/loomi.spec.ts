import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import {
  createDeliveredOrderViaApi,
  formatKes,
  generateUniqueKenyanPhone,
  getCreatorWalletViaApi,
  gotoAndWaitForHydration,
  readOtpFromOutbox,
  signInCreatorViaApi,
  VALID_1X1_PNG_BUFFER,
  type CreateProductResponse,
} from './helpers'

test.describe('Loomi Phase 5 E2E Suite', () => {
  test('E2E-01: creator lookbook /@amara and 72% CheckoutSheet guest flow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 430, height: 844 })
    await gotoAndWaitForHydration(page, '/@amara')

    const feed = page.getByTestId('video-lookbook-feed')
    await expect(feed).toBeVisible()

    const activeSlide = page.locator('[data-video-active="true"]').first()
    await expect(activeSlide).toBeVisible()
    await expect(activeSlide.locator('video[playsinline]')).toBeVisible()
    await expect(activeSlide.locator('.aspect-\\[9\\/16\\]').first()).toBeVisible()

    const avatar = activeSlide
      .locator('[alt="@amara avatar"], [aria-label="@amara avatar"]')
      .first()
    await expect(avatar).toBeVisible()
    await expect(activeSlide).toContainText('@amara')

    const fitNote = activeSlide.getByTestId('creator-fit-note')
    await expect(fitNote).toBeVisible()
    await expect(fitNote).not.toHaveText('')

    const sheet = page.getByTestId('checkout-sheet')
    await expect(sheet).toHaveAttribute('aria-hidden', 'true')

    await activeSlide.getByTestId('shop-look-pill').click()
    await expect(page).toHaveURL(/\/@amara$/)
    await expect(sheet).toHaveAttribute('aria-hidden', 'false')
    await expect(sheet).toBeInViewport()

    const viewport = page.viewportSize()
    const sheetBox = await sheet.boundingBox()
    expect(viewport).not.toBeNull()
    expect(sheetBox).not.toBeNull()
    if (viewport && sheetBox) {
      const ratio = sheetBox.height / viewport.height
      expect(ratio).toBeGreaterThanOrEqual(0.65)
      expect(ratio).toBeLessThanOrEqual(0.78)
    }

    const attribution = page.getByTestId(
      'attribution-maasai-shuka-denim-jacket',
    )
    await expect(attribution).toContainText(
      'Fulfilled by Kawangware Studio · Styled by @amara',
    )

    await page
      .getByTestId('checkout-item-card-maasai-shuka-denim-jacket')
      .click()
    await expect(
      page.getByTestId('checkout-item-card-maasai-shuka-denim-jacket'),
    ).toHaveAttribute('aria-pressed', 'true')

    await expect(page.getByTestId('size-pill-S')).toBeVisible()
    await expect(page.getByTestId('size-pill-M')).toBeVisible()
    await expect(page.getByTestId('size-pill-L')).toBeVisible()
    await expect(page.getByTestId('size-pill-XL')).toBeVisible()
    await page.getByTestId('size-pill-M').click()
    await expect(page.getByTestId('size-pill-M')).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await expect(page.getByTestId('delivery-option-pickup_mtaani')).toBeVisible()
    await expect(
      page.getByTestId('delivery-option-same_day_rider'),
    ).toBeVisible()
    await expect(page.getByTestId('delivery-option-dhl_diaspora')).toBeVisible()
    await page.getByTestId('delivery-option-pickup_mtaani').click()
    await expect(
      page.getByTestId('delivery-option-pickup_mtaani'),
    ).toHaveAttribute('aria-pressed', 'true')

    await page.getByTestId('rail-mpesa-kes').click()
    await expect(page.getByTestId('rail-mpesa-kes')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByTestId('summary-item-total')).toContainText(
      'KES 4,500',
    )
    await expect(page.getByTestId('summary-grand-total')).toContainText(
      'KES 4,700',
    )

    await page.getByTestId('rail-card-usd').click()
    await expect(page.getByTestId('rail-card-usd')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByTestId('summary-item-total')).toContainText('$35.00')
    await expect(page.getByTestId('summary-grand-total')).toContainText(
      '$37.00',
    )

    await expect(page.locator('#loomi-buyer-location')).toBeVisible()
    await expect(page.locator('#loomi-buyer-phone')).toBeVisible()
    await expect(page.locator('input[type="password"]')).toHaveCount(0)
  })

  test('E2E-02: direct product drop link opens CheckoutSheet immediately', async ({
    page,
  }) => {
    await gotoAndWaitForHydration(page, '/buy/maasai-shuka-denim-jacket')

    const sheet = page.getByTestId('checkout-sheet')
    await expect(sheet).toHaveAttribute('aria-hidden', 'false')
    await expect(sheet).toBeInViewport()

    const itemCards = page.locator('[data-testid^="checkout-item-card-"]')
    await expect(itemCards).toHaveCount(1)
    await expect(
      page.getByTestId('checkout-item-card-maasai-shuka-denim-jacket'),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  test('E2E-03: guest checkout submits STK poller, simulates payment, and navigates to /t/:token', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 430, height: 844 })
    await gotoAndWaitForHydration(page, '/@amara')

    await page
      .locator('[data-video-active="true"]')
      .first()
      .getByTestId('shop-look-pill')
      .click()

    const sheet = page.getByTestId('checkout-sheet')
    await expect(sheet).toHaveAttribute('aria-hidden', 'false')

    await page
      .getByTestId('checkout-item-card-maasai-shuka-denim-jacket')
      .click()
    await page.getByTestId('rail-mpesa-kes').click()
    await page.getByTestId('size-pill-M').click()
    await page.getByTestId('delivery-option-pickup_mtaani').click()
    await page
      .locator('#loomi-buyer-location')
      .fill('Pickup Mtaani - Westlands Sarit')
    await page.locator('#loomi-buyer-phone').fill('0712345678')

    await page.getByTestId('checkout-submit-btn').click()

    const poller = page.getByTestId('stk-status-poller')
    await expect(poller).toBeVisible()
    await expect(poller).toContainText('LOOMI ESCROW')
    await expect(page.getByTestId('stk-order-status')).toHaveText(
      'PENDING_PAY',
    )

    await page.getByTestId('simulate-payment-btn').click()

    await expect(page.getByTestId('stk-order-status')).toHaveText(
      'PAID_IN_ESCROW',
    )

    const trackLink = page.getByTestId('track-order-link')
    await expect(trackLink).toBeVisible()
    await expect(trackLink).toContainText('Track Order')
    await trackLink.click()

    await expect(page).toHaveURL(/\/t\/[^/]+$/)
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'PAID_IN_ESCROW',
    )
  })

  test('E2E-04: creator studio OTP onboarding, SKU creation, partner tagging, publish, and dual-currency wallet', async ({
    page,
  }) => {
    const uniqueSuffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`
    const uniquePhone = generateUniqueKenyanPhone()
    const uniqueHandle = `e2e_${uniqueSuffix}`
    const skuTitle = `E2E Shuka Jacket ${uniqueSuffix}`

    await gotoAndWaitForHydration(page, '/studio/settings')

    await page.locator('#otp-phone').fill(uniquePhone)
    await page.getByTestId('send-otp-btn').click()

    let otpCode = ''
    const otpBanner = page.getByTestId('dev-otp-banner')
    const bannerVisible = await otpBanner
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false)

    if (bannerVisible) {
      const bannerText = await otpBanner.innerText()
      const match = bannerText.match(/\b(\d{6})\b/)
      if (match?.[1]) {
        otpCode = match[1]
      }
    }
    if (!otpCode) {
      const normalized = `254${uniquePhone.slice(1)}`
      otpCode = await readOtpFromOutbox(page.request, normalized)
    }

    await page.locator('#otp-code').fill(otpCode)
    await page.getByTestId('verify-otp-btn').click()

    const handleInput = page.locator('#creator-handle')
    await expect(handleInput).toBeVisible()
    await handleInput.fill(uniqueHandle)

    await page.getByTestId('role-option-both').click()
    await page.locator('#payout-method').selectOption('mpesa')
    await page.locator('#payout-destination').fill(uniquePhone)
    await page.locator('#pickup-locker').fill('PM-WESTLANDS-04')
    await page.locator('#fit-note').fill('5\'8" wearing M — tailored fit.')
    await page.getByTestId('save-profile-btn').click()

    await expect(page.getByTestId('profile-save-status')).toBeVisible()
    await expect(page.getByTestId('studio-handle-badge')).toHaveText(
      `@${uniqueHandle}`,
    )

    await gotoAndWaitForHydration(page, '/studio/upload')

    await page.getByTestId('simulate-upload-btn').click()
    await expect(page.getByTestId('uploaded-stream-info')).toBeVisible()

    await page.locator('#sku-title').fill(skuTitle)
    await page.locator('#sku-price-kes').fill('4200')
    await page.locator('#sku-sizes').fill('S, M, L')
    await page.locator('#sku-stock').fill('5')
    await page.getByTestId('create-sku-btn').click()
    await expect(page.getByText(skuTitle).first()).toBeVisible()

    const partnerRow = page.getByTestId(
      'taggable-product-zuri-kiondo-silk-slip',
    )
    await expect(partnerRow).toBeVisible()
    const tagButton = partnerRow.getByRole('button')
    await tagButton.click()
    await expect(tagButton).toHaveText('Tagged')

    await page
      .locator('#video-caption')
      .fill('Nairobi lookbook edit with own drop and Zuri partner slip')
    await page.getByTestId('publish-video-btn').click()
    await expect(page.getByTestId('publish-video-status')).toBeVisible()

    await gotoAndWaitForHydration(page, '/studio')

    const kesCard = page.getByTestId('wallet-card-KES')
    await expect(kesCard).toBeVisible()
    await expect(kesCard).toContainText('Pending Escrow')
    await expect(kesCard).toContainText('Available Balance')
    await expect(page.getByTestId('wallet-kes-pending')).toBeVisible()
    await expect(page.getByTestId('wallet-kes-available')).toBeVisible()

    const usdCard = page.getByTestId('wallet-card-USD')
    await expect(usdCard).toBeVisible()
    await expect(usdCard).toContainText('Pending Escrow')
    await expect(usdCard).toContainText('Available Balance')
    await expect(page.getByTestId('wallet-usd-pending')).toBeVisible()
    await expect(page.getByTestId('wallet-usd-available')).toBeVisible()
  })

  test('E2E-05: buyer dispute requires photo and pauses escrow; confirm received immediately releases creator split', async ({
    page,
    playwright,
  }, testInfo) => {
    const amara = await signInCreatorViaApi(page.request, '0733345603')
    const initialWallet = await getCreatorWalletViaApi(page.request)
    const baselineAvailable = initialWallet.balances.KES.availableBalance

    await gotoAndWaitForHydration(page, '/studio')
    await expect(page.getByTestId('wallet-kes-available')).toHaveText(
      formatKes(baselineAvailable),
    )

    const brandApi = await playwright.request.newContext({
      baseURL: testInfo.project.use.baseURL ?? 'http://localhost:3000',
    })

    let productId = ''
    try {
      const brandPhone = generateUniqueKenyanPhone()
      await signInCreatorViaApi(brandApi, brandPhone)

      const productTitle = `E2E Dispute Verify SKU ${Date.now().toString(36)}`
      const createProductRes = await brandApi.post('/api/studio/products', {
        data: {
          title: productTitle,
          price_kes: 4000,
          stock_count: 10,
          sizes_json: ['S', 'M', 'L'],
          allow_stylist_tagging: true,
          stylist_commission_pct: 15,
        },
      })
      expect(createProductRes.status()).toBe(201)
      const createdProduct =
        (await createProductRes.json()) as CreateProductResponse
      expect(createdProduct.ok).toBe(true)
      productId = createdProduct.product.id
    } finally {
      await brandApi.dispose()
    }

    const orderA = await createDeliveredOrderViaApi(page.request, {
      productId,
      stylistId: amara.id,
      buyerPhone: '0799111222',
      idempotencyKey: `e2e05-a-${randomUUID()}`,
    })

    const orderB = await createDeliveredOrderViaApi(page.request, {
      productId,
      stylistId: amara.id,
      buyerPhone: '0799111333',
      idempotencyKey: `e2e05-b-${randomUUID()}`,
    })

    const expectedSplitPerOrder = 600 // 15% of 4000 KES
    const beforeDisputeWallet = await getCreatorWalletViaApi(page.request)
    const availableBeforeDispute =
      beforeDisputeWallet.balances.KES.availableBalance
    const pendingBeforeDispute = beforeDisputeWallet.balances.KES.pendingEscrow
    expect(availableBeforeDispute).toBe(baselineAvailable)

    // Order A: Report Issue requires photo upload, then pauses escrow in DISPUTED
    await gotoAndWaitForHydration(page, `/t/${orderA.trackingToken}`)
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'DELIVERED',
    )
    await expect(page.getByTestId('tracking-timeline')).toBeVisible()

    await page.getByTestId('report-issue-btn').click()
    const modal = page.getByTestId('report-issue-modal')
    await expect(modal).toBeVisible()

    await page
      .getByTestId('issue-reason-input')
      .fill('Seam tear along shoulder panel')
    await page.getByTestId('submit-dispute-btn').click()

    await expect(modal).toBeVisible()
    await expect(
      modal
        .locator('[role="alert"]')
        .or(
          modal.getByText(
            /photo is required|upload a photo|please upload|missing.*photo|attach.*photo/i,
          ),
        )
        .first(),
    ).toBeVisible()
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'DELIVERED',
    )

    await page.getByTestId('issue-photo-input').setInputFiles({
      name: 'damage-proof.png',
      mimeType: 'image/png',
      buffer: VALID_1X1_PNG_BUFFER,
    })
    await expect(page.getByTestId('uploaded-photo-preview')).toBeVisible()

    await page.getByTestId('submit-dispute-btn').click()
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'DISPUTED',
    )

    const afterDisputeWallet = await getCreatorWalletViaApi(page.request)
    expect(afterDisputeWallet.balances.KES.availableBalance).toBe(
      availableBeforeDispute,
    )
    expect(afterDisputeWallet.balances.KES.pendingEscrow).toBe(
      pendingBeforeDispute,
    )

    // Order B: Confirm Received immediately releases escrow split to @amara
    await gotoAndWaitForHydration(page, `/t/${orderB.trackingToken}`)
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'DELIVERED',
    )

    await page.getByTestId('confirm-received-btn').click()
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'RELEASED',
    )

    const afterConfirmWallet = await getCreatorWalletViaApi(page.request)
    const expectedAfterAvailable =
      availableBeforeDispute + expectedSplitPerOrder
    expect(afterConfirmWallet.balances.KES.availableBalance).toBe(
      expectedAfterAvailable,
    )

    await gotoAndWaitForHydration(page, '/studio')
    await expect(page.getByTestId('wallet-kes-available')).toHaveText(
      formatKes(expectedAfterAvailable),
    )
  })

  test('E2E-06: landing page hero, preview card, handle claim redirect, and /track OTP lookup', async ({
    page,
  }) => {
    await gotoAndWaitForHydration(page, '/')

    await expect(
      page.getByRole('heading', {
        name: /Where video lookbooks become instant storefronts/i,
      }),
    ).toBeVisible()

    const navTrackLink = page.getByTestId('nav-track-link')
    await expect(navTrackLink).toBeVisible()
    await expect(navTrackLink).toHaveAttribute('href', '/track')

    // Landing navbar has strictly 3 logged-out items: How It Works, Track Order, Sign In
    const landingNav = page.getByTestId('landing-navbar')
    await expect(landingNav.locator('a')).toHaveCount(3)
    await expect(page.getByTestId('nav-how-it-works-link')).toHaveAttribute(
      'href',
      '#how-it-works',
    )
    await expect(page.getByTestId('nav-signin-link')).toHaveAttribute(
      'href',
      '/auth',
    )
    await expect(landingNav).not.toContainText('Explore')
    await expect(landingNav).not.toContainText('Creator Studio')

    // Scroll through / from top to bottom to verify every RevealOnScroll section & expanded footer reveals
    const revealCount = await page.locator('[data-reveal-scroll="true"]').count()
    expect(revealCount).toBeGreaterThanOrEqual(20)
    await page.evaluate(async () => {
      const step = Math.max(300, Math.floor(window.innerHeight * 0.6))
      for (let y = 0; y <= document.body.scrollHeight; y += step) {
        window.scrollTo(0, y)
        await new Promise((r) => setTimeout(r, 90))
      }
      window.scrollTo(0, document.body.scrollHeight)
      await new Promise((r) => setTimeout(r, 150))
    })
    await expect(
      page.locator('[data-reveal-scroll="true"][data-reveal-visible="false"]'),
    ).toHaveCount(0)
    await expect(page.getByTestId('landing-footer')).toBeVisible()
    await page
      .locator('#footer-newsletter-email')
      .fill('updates@nairobiatelier.ke')
    await page.getByTestId('footer-newsletter-submit').click()
    await expect(page.getByTestId('footer-newsletter-status')).toContainText(
      'updates@nairobiatelier.ke',
    )
    await page.evaluate(() => window.scrollTo(0, 0))

    const previewLink = page
      .locator(
        'a[href="/@amara"], a[href="/%40amara"], a[href="/amara"], a[href^="/buy/"]',
      )
      .first()
    await expect(previewLink).toBeVisible()

    const inactiveToggle = page
      .locator(
        'button:not([type="submit"])[aria-pressed="false"], button:not([type="submit"])[aria-selected="false"]',
      )
      .filter({
        hasText: /USD|KES|Card|M-Pesa|Next|Switch|Preview|Look|Item/i,
      })
    const switchToggle = page
      .locator('button:not([type="submit"])')
      .filter({ hasText: /USD|KES|Card|M-Pesa|Next|Switch/i })
    const fallbackToggle = page
      .locator('button:not([type="submit"])')
      .filter({ hasText: /Preview|Look|Item/i })

    const previewToggleBtn =
      (await inactiveToggle.count()) > 0
        ? inactiveToggle.first()
        : (await switchToggle.count()) > 0
          ? switchToggle.first()
          : fallbackToggle.first()
    await expect(previewToggleBtn).toBeVisible()
    const pressedBefore = await previewToggleBtn.getAttribute('aria-pressed')
    const selectedBefore = await previewToggleBtn.getAttribute('aria-selected')
    const btnTextBefore = await previewToggleBtn.innerText()
    const hrefBefore = await previewLink.getAttribute('href')
    const pageTextBefore = await page.locator('body').innerText()

    await previewToggleBtn.click()

    await expect
      .poll(async () => {
        const hasToggleBtn = (await previewToggleBtn.count()) > 0
        const pressedAfter = hasToggleBtn
          ? await previewToggleBtn.getAttribute('aria-pressed')
          : null
        const selectedAfter = hasToggleBtn
          ? await previewToggleBtn.getAttribute('aria-selected')
          : null
        const btnTextAfter = hasToggleBtn
          ? await previewToggleBtn.innerText()
          : null
        const hrefAfter =
          (await previewLink.count()) > 0
            ? await previewLink.getAttribute('href')
            : null
        const pageTextAfter = await page.locator('body').innerText()
        return (
          pressedAfter !== pressedBefore ||
          selectedAfter !== selectedBefore ||
          btnTextAfter !== btnTextBefore ||
          hrefAfter !== hrefBefore ||
          pageTextAfter !== pageTextBefore
        )
      })
      .toBe(true)

    const claimHandle = `e2e_claim_${Date.now().toString(36)}`
    const claimFieldSelector =
      'input[type="text"], input:not([type]), input[placeholder*="handle" i], input[aria-label*="handle" i]'
    const claimForm = page
      .locator('form')
      .filter({ has: page.locator(claimFieldSelector) })
      .first()
    const claimInput = claimForm.locator(claimFieldSelector).first()
    await expect(claimInput).toBeVisible()
    await claimInput.fill(`@${claimHandle}`)

    const claimFormSubmit = claimForm
      .locator('button[type="submit"], button:not([type])')
      .first()
    await claimFormSubmit.click()

    await expect(page).toHaveURL(
      new RegExp(`/studio/settings\\?handle=${claimHandle}`),
    )

    // Complete OTP sign-in on /studio/settings?handle=... to confirm prefill
    const freshPhone = generateUniqueKenyanPhone()
    await page.locator('#otp-phone').fill(freshPhone)
    await page.getByTestId('send-otp-btn').click()

    let settingsOtp = ''
    const settingsOtpBanner = page.getByTestId('dev-otp-banner')
    const hasSettingsBanner = await settingsOtpBanner
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false)

    if (hasSettingsBanner) {
      const text = await settingsOtpBanner.innerText()
      const match = text.match(/\b(\d{6})\b/)
      if (match?.[1]) {
        settingsOtp = match[1]
      }
    }
    if (!settingsOtp) {
      settingsOtp = await readOtpFromOutbox(
        page.request,
        `254${freshPhone.slice(1)}`,
      )
    }

    await page.locator('#otp-code').fill(settingsOtp)
    await page.getByTestId('verify-otp-btn').click()

    await expect(page.locator('#creator-handle')).toHaveValue(claimHandle)

    // Session-based redirects: visiting / and /auth while signed in redirects immediately to /studio
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL(/\/studio$/)

    await page.goto('/auth', { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL(/\/studio$/)

    // Public storefront routes remain accessible even while signed in
    await gotoAndWaitForHydration(page, '/@amara')
    await expect(page).toHaveURL(/\/@amara$/)
    await expect(page.getByTestId('video-lookbook-feed')).toBeVisible()

    // Sign out from /studio clears session cookie and redirects to /
    await gotoAndWaitForHydration(page, '/studio')
    await page.getByTestId('studio-signout-btn').click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByTestId('nav-track-link')).toBeVisible()

    // Navigate from / via header link to /track and confirm unified 3-item navbar
    await page.getByTestId('nav-track-link').click()
    await expect(page).toHaveURL(/\/track$/)

    const trackNav = page.getByTestId('landing-navbar')
    await expect(trackNav.locator('a')).toHaveCount(3)
    await expect(trackNav).toContainText('How It Works')
    await expect(trackNav).toContainText('Track Order')
    await expect(trackNav).toContainText('Sign In')
    await expect(trackNav).not.toContainText('Explore')
    await expect(trackNav).not.toContainText('Creator Studio')

    // Check /auth has no "Back to Home" and clicking Loomi logo returns to /
    await page.getByTestId('nav-signin-link').click()
    await expect(page).toHaveURL(/\/auth$/)
    await expect(page.getByText(/Back to Home/i)).toHaveCount(0)
    await page.getByTestId('auth-logo-link').click()
    await expect(page).toHaveURL(/\/$/)

    // Return to /track and look up seeded LM-100001
    await page.getByTestId('nav-track-link').click()
    await expect(page).toHaveURL(/\/track$/)

    await page.getByTestId('track-phone-input').fill('0711000111')
    await page.getByTestId('track-send-otp-btn').click()

    let trackOtp = ''
    const trackBanner = page.getByTestId('track-dev-otp-banner')
    const hasTrackBanner = await trackBanner
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false)

    if (hasTrackBanner) {
      const text = await trackBanner.innerText()
      const match = text.match(/\b(\d{6})\b/)
      if (match?.[1]) {
        trackOtp = match[1]
      }
    }
    if (!trackOtp) {
      trackOtp = await readOtpFromOutbox(page.request, '254711000111')
    }

    await page.getByTestId('track-otp-input').fill(trackOtp)
    await page.getByTestId('track-verify-otp-btn').click()

    await expect(page.getByTestId('track-orders-list')).toBeVisible()
    const orderLink = page.getByTestId('track-order-link-LM-100001')
    await expect(orderLink).toBeVisible()
    await orderLink.click()

    await expect(page).toHaveURL(/\/t\/trk-demo-escrow-100001$/)
    await expect(page.getByTestId('tracking-order-status')).toHaveText(
      'PAID_IN_ESCROW',
    )
  })
})
