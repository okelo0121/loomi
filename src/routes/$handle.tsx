import { createFileRoute, Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { CheckoutSheet } from '@/components/CheckoutSheet'
import { VideoLookbook } from '@/components/VideoLookbook'
import type {
  CheckoutSheetItem,
  LookbookVideoItem,
} from '@/lib/lookbook-helpers'
import { getLookbookByHandleFn } from '@/server/lookbook'

export const Route = createFileRoute('/$handle')({
  loader: ({ params }) =>
    getLookbookByHandleFn({
      data: { handle: params.handle },
    }),
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData
          ? `@${loaderData.creator.handle} — Loomi Lookbook`
          : 'Lookbook — Loomi',
      },
    ],
  }),
  component: HandleLookbookPage,
  notFoundComponent: HandleNotFound,
})

function HandleLookbookPage() {
  const data = Route.useLoaderData()
  const [sheetOpen, setSheetOpen] = useState(false)
  const [selectedVideoId, setSelectedVideoId] = useState<string>(
    data.videos[0]?.id ?? '',
  )

  const activeVideo =
    data.videos.find((video) => video.id === selectedVideoId) ?? data.videos[0]

  const checkoutItems: CheckoutSheetItem[] = useMemo(() => {
    if (!activeVideo) return []
    return activeVideo.tags.map((tag) => ({
      ...tag,
      stylistId: data.creator.id,
      stylistHandle: data.creator.handle,
      videoId: activeVideo.id,
    }))
  }, [activeVideo, data.creator.handle, data.creator.id])

  const handleOpenShopLook = (video: LookbookVideoItem) => {
    setSelectedVideoId(video.id)
    if (video.tags.length > 0) {
      setSheetOpen(true)
    }
  }

  return (
    <main className="min-h-[100dvh] w-full bg-[#09090B] text-white">
      <VideoLookbook
        creator={data.creator}
        videos={data.videos}
        activeVideoId={activeVideo?.id}
        onOpenShopLook={handleOpenShopLook}
      />

      <CheckoutSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        items={checkoutItems}
        initialSelectedProductId={checkoutItems[0]?.id}
        videoId={activeVideo?.id ?? null}
      />
    </main>
  )
}

function HandleNotFound() {
  return (
    <main
      data-testid="handle-not-found"
      className="mx-auto flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[#FAF9F6] px-6 text-center text-[#141413]"
    >
      <div className="w-full max-w-md rounded-3xl border border-[#E5E2DC] bg-white p-8">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#6B6862]">
          404 · Lookbook Not Found
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold leading-[1.05] tracking-[-0.035em] text-[#141413]">
          Creator handle not found
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#6B6862]">
          This Loomi creator storefront doesn&apos;t exist yet or the link has a
          typo.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            to="/$handle"
            params={{ handle: '@amara' }}
            className="rounded-full bg-[#141413] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#2A2926]"
          >
            Browse @amara
          </Link>
          <Link
            to="/"
            className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-xs font-semibold text-[#141413] transition hover:bg-[#F3F1EC]"
          >
            Go Home
          </Link>
        </div>
      </div>
    </main>
  )
}
