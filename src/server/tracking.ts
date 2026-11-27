import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { db } from '@/db'
import {
  ensureSeededRuntimeDb,
  queryOrderTrackingByToken,
  type OrderTrackingData,
} from './tracking.server'

export type {
  BuyerTrackedOrderSummary,
  OrderTrackingCreatorDto,
  OrderTrackingData,
  OrderTrackingOrderDto,
  OrderTrackingProductDto,
} from './tracking.server'

export const getOrderTrackingFn = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      token: z.string().min(1),
    }),
  )
  .handler(async ({ data }): Promise<OrderTrackingData> => {
    await ensureSeededRuntimeDb()
    const result = await queryOrderTrackingByToken(db, data.token)
    if (!result) {
      throw notFound()
    }
    return result
  })
