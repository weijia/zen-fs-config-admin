import { describe, it, expect } from 'vitest'
import { canonicalEntryUrl } from '../lib/entry-url'

describe('canonicalEntryUrl', () => {
  // 托管平台对「根路径 + 查询串」回 404 JSON，刷新就白屏，所以必须落到 /index.html
  it('根路径带查询串时改写到 /index.html，保留查询串与 hash', () => {
    expect(canonicalEntryUrl('/', '?_u=mxh3b5yz', '#/dashboard')).toBe(
      '/index.html?_u=mxh3b5yz#/dashboard',
    )
    expect(canonicalEntryUrl('', '?__r=123', '')).toBe('/index.html?__r=123')
  })

  it('根路径没有查询串时保持原样（`/` 能正常返回 index.html）', () => {
    expect(canonicalEntryUrl('/', '', '#/files')).toBe('/#/files')
  })

  it('非根路径带查询串是正常的，不动它', () => {
    expect(canonicalEntryUrl('/dashboard', '?_u=mxh3b5yz', '')).toBe('/dashboard?_u=mxh3b5yz')
    expect(canonicalEntryUrl('/index.html', '?a=1', '#/x')).toBe('/index.html?a=1#/x')
  })
})
