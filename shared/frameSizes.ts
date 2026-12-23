/**
 * Screen and social frame sizes for the Inspector's size menu, in CSS px. Print
 * sizes live in shared/printSizes.ts: they are paper in mm plus bleed.
 */

export type ScreenSizeGroup = 'phone' | 'tablet' | 'desktop' | 'social'

export interface ScreenSize {
  id: string
  label: string
  group: ScreenSizeGroup
  width: number
  height: number
}

const size = (group: ScreenSizeGroup, id: string, label: string, width: number, height: number): ScreenSize => ({
  id,
  label,
  group,
  width,
  height,
})

export const SCREEN_SIZES: readonly ScreenSize[] = [
  size('phone', 'iphone-17', 'iPhone 17', 402, 874),
  size('phone', 'iphone-17-pro-max', 'iPhone 17 Pro Max', 440, 956),
  size('phone', 'iphone-16', 'iPhone 16', 393, 852),
  size('phone', 'iphone-16-plus', 'iPhone 16 Plus', 430, 932),
  size('phone', 'iphone-se', 'iPhone SE', 375, 667),
  size('phone', 'android-compact', 'Android Compact', 412, 917),
  size('phone', 'android-medium', 'Android Medium', 700, 840),
  size('tablet', 'ipad-mini', 'iPad mini', 744, 1133),
  size('tablet', 'ipad-pro-11', 'iPad Pro 11"', 834, 1194),
  size('tablet', 'ipad-pro-13', 'iPad Pro 13"', 1032, 1376),
  size('tablet', 'android-expanded', 'Android Expanded', 1280, 800),
  size('desktop', 'macbook-air', 'MacBook Air', 1280, 832),
  size('desktop', 'macbook-pro-14', 'MacBook Pro 14"', 1512, 982),
  size('desktop', 'macbook-pro-16', 'MacBook Pro 16"', 1728, 1117),
  size('desktop', 'desktop', 'Desktop', 1440, 1024),
  size('desktop', 'hd', 'HD 1080p', 1920, 1080),
  size('social', 'instagram-post', 'Instagram post', 1080, 1350),
  size('social', 'instagram-square', 'Instagram square', 1080, 1080),
  size('social', 'story', 'Story / Reel', 1080, 1920),
  size('social', 'x-post', 'X post', 1600, 900),
  size('social', 'facebook-post', 'Facebook / link preview', 1200, 630),
  size('social', 'linkedin-post', 'LinkedIn post', 1200, 627),
  size('social', 'youtube-thumbnail', 'YouTube thumbnail', 1280, 720),
  size('social', 'youtube-banner', 'YouTube banner', 2560, 1440),
]

/** The screen size a frame is exactly, if any (the first listed wins where two share a size). */
export function screenSizeFor(frame: { width: number; height: number }): ScreenSize | null {
  return SCREEN_SIZES.find((s) => s.width === frame.width && s.height === frame.height) ?? null
}
