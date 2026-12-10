/**
 * 入口 URL 规范化。
 *
 * 静态托管（MaoziYun 3.18.0）会把「根路径 + 查询串」的请求（`/?_u=xxx`）当成
 * 文件名去解析，直接回：
 *   {"code":"not_found","message":"File with such name does not exist.","status":404}
 * 而 `/index.html?_u=xxx`、`/dashboard?_u=xxx` 都正常返回 index.html。
 *
 * 平台首次打开应用时用的是 `/index.html?_u=xxx`，随后地址栏被改成 `/?_u=xxx`，
 * 于是任何一次刷新都落到那条 404 上。这里把入口统一改回真实文件路径。
 */
export function canonicalEntryUrl(pathname: string, search: string, hash: string): string {
  const atRoot = pathname === '' || pathname === '/';
  if (atRoot && search) return `/index.html${search}${hash}`;
  return `${pathname}${search}${hash}`;
}
