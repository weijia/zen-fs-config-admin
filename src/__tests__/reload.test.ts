/// <reference types="node" />
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { reloadApp } from '../lib/update-check'

describe('reloadApp', () => {
  it('只调用一次重载，不碰地址栏', () => {
    const reload = vi.fn()
    reloadApp(reload)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  // 回归守卫：my-skills/pwa-update-toast 记的坑 —— 往地址栏塞 `?_u=<时间戳>`
  // 会被带签名/按路径分发的静态托管判成不存在的文件，整页变成一页 404 JSON。
  it('update-check 源码里不再出现伪造的防缓存参数', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/update-check.ts'), 'utf-8')
    expect(src).not.toMatch(/searchParams\.set\(\s*['"]_u['"]/)
    expect(src).not.toMatch(/searchParams\.set\(\s*['"]t['"]/)
    expect(src).not.toContain('reloadWithBuster')
  })
})
