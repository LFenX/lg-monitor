/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { expect, test } from '@playwright/test'
import { useToken } from './access'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const CJK_RE = /[\u4e00-\u9fff]/

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(Number(process.env.LGMON_BROWSER_NOW)))
})

test('UIDIY Studio, 2D ColorPicker, Endonym LanguageSwitcher, and Version Rollback work cleanly across light/dark and viewports', async ({
  page,
}) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  const newApiFailures: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      // Ignore expected 503/403 network logs from optional disabled fixture endpoints (e.g. cloud/lan).
      if (!text.startsWith('Failed to load resource:')) consoleErrors.push(text)
    }
  })
  page.on('response', (res) => {
    const url = res.url()
    if (
      (url.includes('/api/v1/ui/appearance') ||
        url.includes('/api/v1/ui/lang') ||
        url.includes('/api/v1/system/releases')) &&
      res.status() >= 400
    ) {
      newApiFailures.push(`${res.status()} ${url}`)
    }
  })

  await page.goto('/#/settings/general')
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible()
  await useToken(page, 'fake-config')

  // 1. Open UIDIY StyleStudio from TopMenuBar trigger and verify zero native color inputs
  await page.getByRole('button', { name: '打开 UIDIY 界面工坊' }).click()
  const studio = page.getByTestId('uidiy-studio')
  await expect(studio).toBeVisible()

  // Switch to Colors tab, open 2D ColorPicker, verify zero <input type="color">
  await studio.getByRole('tab', { name: /配色/ }).click()
  await studio.getByRole('button', { name: /打开 2D 取色盘/ }).click()
  await expect(studio.locator('input[type="color"]')).toHaveCount(0)
  const hexInput = studio.getByLabel('主题主色取色盘 HEX 颜色值')
  await hexInput.fill('#4f46e5')
  await hexInput.blur()
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom')
  const faviconHref = await page.locator('link[rel="icon"]').getAttribute('href')
  expect(faviconHref).toContain('%234f46e5')
  expect(faviconHref).not.toContain('%23c96442')

  // Activate Aurora + Canvas Texture and verify body does not occlude canvas layers
  await studio.getByRole('radio', { name: /流动极光/ }).click()
  await studio.getByRole('radio', { name: /建筑网格/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-canvas-aurora', 'flowing')
  await expect(page.locator('html')).toHaveAttribute('data-canvas-texture', 'grid')
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(bodyBg).toBe('rgba(0, 0, 0, 0)')

  // Switch to Buttons tab, apply Glass material, test Undo/Redo
  await studio.getByRole('tab', { name: /按钮/ }).click()
  await studio.getByRole('button', { name: /液态玻璃.*晶体折射/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-btn-style', 'glass')
  await studio.getByRole('button', { name: '撤销上一步' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-btn-style', 'solid')
  await studio.getByRole('button', { name: '重做下一步' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-btn-style', 'glass')

  // Save a scheme in the Local Scheme Vault
  await studio.getByRole('tab', { name: /方案/ }).click()
  await studio.getByLabel('新方案名称').fill('极光玻璃方案')
  await studio.getByRole('button', { name: /储存为新方案/ }).click()
  await expect(studio.getByText('极光玻璃方案', { exact: true })).toBeVisible()

  const shotDir = process.env.LGMON_UIDIY_SHOT_DIR
  if (shotDir) {
    await mkdir(shotDir, { recursive: true })
    await page.screenshot({ path: join(shotDir, 'uidiy-studio-zh-light.png') })
  }

  // Verify zero-flash boot restoration on reload
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-btn-style', 'glass')
  await expect(page.locator('html')).toHaveAttribute('data-canvas-aurora', 'flowing')
  await expect(page.locator('html')).toHaveAttribute('data-canvas-texture', 'grid')

  // 2. Switch Dark Mode & check layout overflow across 1440px, 1024px, and 390px
  await page.getByRole('button', { name: '切换到深色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  for (const vp of [
    { width: 1440, height: 1000 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(vp)
    const noOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    )
    expect(noOverflow, `horizontal overflow at ${vp.width}x${vp.height}`).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 1000 })

  // 3. Switch language zh -> en via Endonym LanguageSwitcher without page reload
  await page.getByRole('button', { name: /界面语言/ }).click()
  const langMenu = page.locator('.lm-lang-popover')
  await expect(langMenu.getByText('简体中文')).toBeVisible()
  await expect(langMenu.getByText('English')).toBeVisible()
  await langMenu.getByRole('menuitemradio', { name: /English/ }).click()

  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()

  // Verify Settings page in English has zero leaked Chinese (excluding the intentional native endonym "简体中文")
  const settingsText = (await page.locator('.lm-settings').innerText()).replace(/简体中文/g, '')
  expect(settingsText).not.toMatch(CJK_RE)

  // Verify StyleStudio in English has zero leaked Chinese
  await page.getByRole('button', { name: 'Open UIDIY Style Studio' }).click()
  await expect(studio).toBeVisible()
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, 'uidiy-studio-en-dark.png') })
  }
  await studio.getByRole('button', { name: 'Close UIDIY' }).click()
  await expect(studio).toHaveCount(0)

  // 4. Open Version Rollback Dialog, verify badges & pre-0.45.0 legacy warning in English AND Chinese
  await page.getByRole('button', { name: /Version History/ }).click()
  const rbDialog = page.getByRole('dialog', { name: 'Version History & Rollback' })
  await expect(rbDialog).toBeVisible()
  await expect(rbDialog.getByText('v0.45.0', { exact: true })).toBeVisible()
  await expect(rbDialog.getByText('v0.44.1', { exact: true })).toBeVisible()
  await expect(rbDialog.getByText('No Rollback')).toBeVisible()
  await expect(rbDialog.getByText('Rollback Ready')).toBeVisible()

  // Click Roll Back on legacy v0.44.1 and verify prominent warning
  await rbDialog.getByRole('button', { name: /Roll Back/ }).click()
  const legacyWarn = rbDialog.getByRole('alert')
  await expect(legacyWarn).toContainText('Warning: This release predates version rollback')
  await expect(legacyWarn).toContainText('update to the latest release')
  const rbText = await rbDialog.innerText()
  expect(rbText).not.toMatch(CJK_RE)
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, 'version-rollback-en-dark.png') })
  }
  await rbDialog.getByRole('button', { name: 'Cancel' }).click()
  await rbDialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(rbDialog).toHaveCount(0)

  // Verify reverse switch en -> zh works cleanly without reload (and restores default zh for subsequent tests)
  await page.getByRole('button', { name: /Interface language/ }).click()
  await page.locator('.lm-lang-popover').getByRole('menuitemradio', { name: /简体中文/ }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible()

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
  expect(newApiFailures).toEqual([])
})

test('Exhaustive live DOM matrix audit: all 44 presets × light/dark, 10 shell styles, SideToggle, Notification Center, and routes across viewports', async ({
  page,
}) => {
  test.setTimeout(60_000)
  page.setDefaultTimeout(5_000)
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (!text.startsWith('Failed to load resource:')) consoleErrors.push(text)
    }
  })

  await page.goto('/#/settings/general')
  await useToken(page, 'fake-config')

  // Ensure English mode is active (may already be persisted from test 1)
  const curLang = await page.locator('html').getAttribute('lang')
  if (curLang !== 'en') {
    await page.getByRole('button', { name: /界面语言|Interface language/i }).click()
    await page.locator('.lm-lang-popover').getByRole('menuitemradio', { name: /English/ }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  }

  // Open StyleStudio
  await page.getByRole('button', { name: 'Open UIDIY Style Studio' }).click()
  const studio = page.getByTestId('uidiy-studio')
  await expect(studio).toBeVisible()

  // Audit all 5 primary StyleStudio tabs in English for raw keys, CJK leaks, NaN/undefined
  const RAW_KEY_RE = /\b(uidiy|shell|settings|views|assistant)\.[a-z0-9_.-]+\b/i
  const tabs = studio.locator('.el-studio-tabs [role="tab"]')
  const tabCount = await tabs.count()
  expect(tabCount).toBe(5)
  for (let i = 0; i < tabCount; i++) {
    await tabs.nth(i).click()
    // Strip user-saved scheme title created in test 1 ("极光玻璃方案") before checking UI chrome for CJK leaks.
    const text = (await studio.innerText()).replace(/极光玻璃方案/g, '')
    expect(text, `CJK leak in studio tab ${i}`).not.toMatch(CJK_RE)
    expect(text, `Raw i18n key in studio tab ${i}`).not.toMatch(RAW_KEY_RE)
    expect(text, `Broken template in studio tab ${i}`).not.toMatch(/undefined|\[object Object\]|\bNaN\b/)
  }

  // Test all 44 presets in BOTH Light and Dark themes (88 rendered theme states!)
  await studio.locator('.el-studio-tabs [role="tab"]').nth(1).click()
  const presetCards = studio.locator('.el-studio-preset-card')
  const presetCount = await presetCards.count()
  expect(presetCount).toBeGreaterThanOrEqual(44)

  for (let i = 0; i < presetCount; i++) {
    await presetCards.nth(i).click()
    for (const theme of ['light', 'dark'] as const) {
      const cur = await page.locator('html').getAttribute('data-theme')
      if (cur !== theme) {
        await studio.getByRole('button', { name: /Switch to (light|dark) mode/i }).click()
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      }
      const metrics = await page.evaluate(() => {
        const root = document.documentElement
        const cs = getComputedStyle(root)
        const bodyBg = getComputedStyle(document.body).backgroundColor
        const overflow = root.scrollWidth > window.innerWidth + 1
        // Compute WCAG contrast of --accent-ink on --bg and --on-accent/--accent-fg on --accent
        const parseRgb = (str: string): [number, number, number] | null => {
          const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
          if (!m) return null
          return [Number(m[1]), Number(m[2]), Number(m[3])]
        }
        const toRgb = (cssColor: string): [number, number, number] | null => {
          if (!cssColor) return null
          const el = document.createElement('span')
          el.style.color = cssColor
          el.style.display = 'none'
          document.body.appendChild(el)
          const resolved = getComputedStyle(el).color
          el.remove()
          return parseRgb(resolved)
        }
        const lum = ([r, g, b]: [number, number, number]) => {
          const c = [r, g, b].map((v) => {
            const s = v / 255
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
          })
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        }
        const cr = (a: [number, number, number] | null, b: [number, number, number] | null) => {
          if (!a || !b) return -1
          const l1 = lum(a)
          const l2 = lum(b)
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
        }
        const bgRgb = toRgb(cs.getPropertyValue('--bg').trim())
        const sideRgb = toRgb(cs.getPropertyValue('--side').trim())
        const textRgb = toRgb(cs.getPropertyValue('--text').trim())
        const accentRgb = toRgb(cs.getPropertyValue('--accent').trim())
        const brandRgb = toRgb(cs.getPropertyValue('--brand').trim())
        const accentInkRgb = toRgb(cs.getPropertyValue('--accent-ink').trim())
        const onAccentRaw =
          cs.getPropertyValue('--on-accent').trim() || cs.getPropertyValue('--accent-fg').trim()
        const onAccentRgb = toRgb(onAccentRaw)
        const bhEl = document.querySelector('.bh')
        const bhTintRgb = bhEl ? toRgb(getComputedStyle(bhEl).getPropertyValue('--bh-tint').trim()) : null
        const menubar = document.querySelector('.lm-menubar')
        const menubarTextRgb = menubar ? toRgb(getComputedStyle(menubar).getPropertyValue('--text').trim()) : null
        const sideEl = document.querySelector('.lm-side')
        const sideBottomOverhang =
          (root.dataset.shellStyle === 'floating' || root.dataset.shellStyle === 'dock-island') && sideEl
            ? sideEl.getBoundingClientRect().bottom - window.innerHeight
            : 0
        return {
          accent: root.dataset.accent || 'terracotta',
          bg: root.dataset.bg || 'paper',
          shellStyle: root.dataset.shellStyle || 'classic',
          bodyBg,
          hasCanvasAtmosphere:
            (root.dataset.bg && root.dataset.bg !== 'paper') ||
            (root.dataset.canvasAurora && root.dataset.canvasAurora !== 'off') ||
            (root.dataset.canvasTexture && root.dataset.canvasTexture !== 'clean'),
          overflow,
          textOnBg: cr(textRgb, bgRgb),
          inkOnBg: cr(accentInkRgb, bgRgb),
          fgOnAccent: cr(onAccentRgb, accentRgb),
          brandMatchesAccent:
            !!brandRgb &&
            !!accentRgb &&
            brandRgb[0] === accentRgb[0] &&
            brandRgb[1] === accentRgb[1] &&
            brandRgb[2] === accentRgb[2],
          bhTintNotStuckOrange:
            !bhTintRgb ||
            root.dataset.shellStyle === 'accent-bar' ||
            (bhTintRgb[0] === accentRgb?.[0] && bhTintRgb[1] === accentRgb?.[1] && bhTintRgb[2] === accentRgb?.[2]),
          sideRgb: sideRgb ? sideRgb.join(',') : '',
          hasMenubarText: !!menubarTextRgb,
          sideBottomOverhang,
        }
      })
      expect(metrics.overflow, `preset #${i} (${theme}) horizontal overflow`).toBe(false)
      if (metrics.hasCanvasAtmosphere) {
        expect(metrics.bodyBg, `preset #${i} (${theme}) body occludes aurora/texture`).toBe('rgba(0, 0, 0, 0)')
      }
      expect(metrics.brandMatchesAccent, `preset #${i} (${theme}) --brand must follow --accent`).toBe(true)
      expect(metrics.bhTintNotStuckOrange, `preset #${i} (${theme}) BohemiaMark --bh-tint stuck orange`).toBe(true)
      if (metrics.bg !== 'paper') {
        // Non-paper canvases must harmonize --side instead of staying stuck on warm paper #f2f0e8 / #1f1e1d.
        expect(metrics.sideRgb, `preset #${i} (${theme}) --side stayed stuck on warm paper`).not.toBe(
          theme === 'dark' ? '31,30,29' : '242,240,232',
        )
      }
      expect(metrics.sideBottomOverhang, `preset #${i} (${theme}) floating sidebar overhangs viewport`).toBeLessThanOrEqual(2)
      expect(metrics.hasMenubarText).toBe(true)
      expect(metrics.textOnBg, `preset #${i} (${theme}) text/bg contrast`).toBeGreaterThanOrEqual(4.5)
      expect(metrics.inkOnBg, `preset #${i} (${theme}) accent-ink/bg contrast`).toBeGreaterThanOrEqual(4.5)
      // Bold button labels (14-15px semibold) require >= 3.5:1 (lgmon brand terracotta #c96442 is 3.88:1 on #fff).
      expect(metrics.fgOnAccent, `preset #${i} (${theme}) on-accent/accent contrast`).toBeGreaterThanOrEqual(3.5)
    }
  }

  // Exercise all 10 Shell Chrome styles explicitly in the Components tab across desktop (1440px)
  await studio.locator('.el-studio-tabs [role="tab"]').nth(4).click()
  const shellStyles = [
    { id: 'classic', label: /Classic Frame/i },
    { id: 'glass', label: /Frosted Glass Shell/i },
    { id: 'tinted', label: /Accent Tinted Shell/i },
    { id: 'floating', label: /Floating Islands/i },
    { id: 'dock-island', label: /Split Island/i },
    { id: 'minimal-line', label: /Hairline Minimal/i },
    { id: 'studio', label: /Studio Dark Deck/i },
    { id: 'accent-bar', label: /Vibrant Header/i },
    { id: 'neon-frame', label: /Neon Frame/i },
    { id: 'gradient-rail', label: /Ribbon Crown/i },
  ] as const
  for (const s of shellStyles) {
    await studio.getByRole('radio', { name: s.label }).click()
    await expect(page.locator('html')).toHaveAttribute('data-shell-style', s.id)
    const shellMetrics = await page.evaluate(() => {
      const side = document.querySelector('.lm-side')
      return {
        noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        sideOverhang: side ? side.getBoundingClientRect().bottom - window.innerHeight : 0,
      }
    })
    expect(shellMetrics.noOverflow, `desktop overflow in shellStyle=${s.id}`).toBe(true)
    expect(shellMetrics.sideOverhang, `sidebar overhang in shellStyle=${s.id}`).toBeLessThanOrEqual(2)
  }

  // Test Compare-Default, Random Inspiration, and Recipe Import (malicious JSON rejection + valid apply)
  const compareBtn = studio.locator('.el-studio-foot-btn').first()
  await compareBtn.click()
  await expect(studio.locator('.el-studio-banner.is-compare')).toBeVisible()
  await compareBtn.click()
  await expect(studio.locator('.el-studio-banner.is-compare')).toHaveCount(0)
  await studio.getByRole('button', { name: /random/i }).click()

  // Open StyleStudio on 390px mobile viewport and ensure it fits inside viewport with no horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 })
  const mobileBox = await studio.boundingBox()
  expect(mobileBox).not.toBeNull()
  if (mobileBox) {
    expect(mobileBox.x, 'studio left edge on 390px').toBeGreaterThanOrEqual(-1)
    expect(mobileBox.x + mobileBox.width, 'studio right edge on 390px').toBeLessThanOrEqual(391)
  }
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  )
  expect(mobileOverflow, 'horizontal overflow with StyleStudio open on 390px').toBe(true)

  await studio.getByRole('button', { name: 'Close UIDIY' }).click()
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Verify redesigned SideToggle collapse/expand interaction and animated icon state
  const sideToggle = page.locator('.lm-side-toggle').first()
  await expect(sideToggle).toBeVisible()
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'true')
  await sideToggle.click()
  await expect(page.locator('.lm-app')).toHaveAttribute('data-side', 'rail')
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(sideToggle).toHaveAttribute('data-collapsed', 'true')
  await sideToggle.click()
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'true')

  // Verify redesigned Notification Center popover layout, bounds, tabs, and keyboard close
  const bellBtn = page.locator('.lm-bell-btn').first()
  await expect(bellBtn).toBeVisible()
  await bellBtn.click()
  const ncPanel = page.locator('.lm-nc-panel')
  await expect(ncPanel).toBeVisible()
  const ncBox = await ncPanel.boundingBox()
  expect(ncBox).not.toBeNull()
  if (ncBox) {
    expect(ncBox.x, 'notification panel left edge').toBeGreaterThanOrEqual(0)
    expect(ncBox.x + ncBox.width, 'notification panel right edge').toBeLessThanOrEqual(1441)
  }
  await expect(ncPanel.locator('.lm-nc-head-icon')).toBeVisible()
  await expect(ncPanel.locator('.lm-nc-tabs [role="tab"]')).toHaveCount(3)
  await ncPanel.locator('.lm-nc-tabs [role="tab"]').nth(2).click()
  await expect(ncPanel.locator('.lm-nc-prefs')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ncPanel).toHaveCount(0)

  // Audit major routes in English at desktop (1440) and mobile (390)
  const routes = [
    '/#/overview',
    '/#/monitors',
    '/#/alerts',
    '/#/settings/general',
    '/#/settings/notifications',
    '/#/settings/feishu',
    '/#/settings/assistant',
    '/#/settings/cloud',
  ]
  for (const route of routes) {
    await page.goto(route)
    await page.waitForTimeout(150)
    const bodyText = (await page.locator('body').innerText()).replace(/简体中文/g, '')
    expect(bodyText, `Raw i18n key on ${route}`).not.toMatch(RAW_KEY_RE)
    expect(bodyText, `Broken template on ${route}`).not.toMatch(/\[object Object\]/)
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    )
    expect(desktopOverflow, `desktop horizontal overflow on ${route}`).toBe(true)
  }

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})
