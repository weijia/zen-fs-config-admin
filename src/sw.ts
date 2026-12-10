/// <reference lib="WebWorker" />
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'

// Skip waiting on message
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

// Precache all build artifacts (injected by workbox-build)
// @ts-ignore __WB_MANIFEST is injected at build time
precacheAndRoute(self.__WB_MANIFEST)

// Clean up old caches
cleanupOutdatedCaches()

/**
 * 导航兜底。
 *
 * 托管平台（MaoziYun 3.18.0）把「根路径 + 查询串」的请求（`/?_u=xxx`）当文件名
 * 去解析，直接回 404 JSON（File with such name does not exist），一刷新就白屏。
 * 预缓存里已经有 index.html，这里让所有导航请求命中它，再由 SPA 路由接管。
 * 注册在 precacheAndRoute 之后：能精确命中预缓存条目的请求仍先走预缓存。
 */
try {
  const indexUrl = new URL('index.html', self.registration.scope).href
  registerRoute(
    new NavigationRoute(createHandlerBoundToURL(indexUrl), {
      denylist: [/\/assets\//, /\.(?:js|css|png|svg|ico|json|webmanifest)$/],
    }),
  )
} catch (err) {
  // 预缓存里没有 index.html 时不注册兜底，但 SW 本身仍要能装起来。
  console.warn('[sw] navigation fallback disabled:', err)
}
