import { z } from 'zod/v4'
export const WEB_SEARCH_SCHEMA = z.strictObject({
  query: z.string().trim().min(1).describe('检索查询词')
})
export const WEB_FETCH_SCHEMA = z.strictObject({
  url: z.string().trim().min(1)
})
