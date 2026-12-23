/** The bucket size of `reach`, in px: the heatmap route floors to it. */
const REACH_BUCKET = 100

/** Visits by the furthest pixel they saw, in 100px buckets, ascending. */
export type Reach = { y: number; n: number }[]

/** The y (frame px) by which only `share` of measured visits are still
 *  reading: the line a "half of visitors stop here" marker sits on. */
export function reachLine(reach: Reach, share: number): number | undefined {
  const total = reach.reduce((sum, bucket) => sum + bucket.n, 0)
  if (total === 0) return undefined
  let remaining = total
  for (const bucket of reach) {
    remaining -= bucket.n
    /* Empty buckets are omitted. The drop is at this bucket's far edge. */
    if (remaining / total < share) return bucket.y + REACH_BUCKET
  }
  return undefined
}
