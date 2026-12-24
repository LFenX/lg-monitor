import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig } from 'vitest/config'

const COMPRESSIBLE_EXTS = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.txt'])

function precompressEmbeddedAssets() {
  return {
    name: 'lgmon-precompress-assets',
    apply: 'build' as const,
    closeBundle() {
      const assetsDir = resolve(import.meta.dirname, 'dist/assets')
      let entries: string[]
      try {
        entries = readdirSync(assetsDir)
      } catch {
        return
      }
      for (const name of entries) {
        if (!COMPRESSIBLE_EXTS.has(extname(name).toLowerCase())) continue
        const full = join(assetsDir, name)
        const info = statSync(full)
        if (!info.isFile() || info.size < 1024) continue
        const raw = readFileSync(full)
        const gz = gzipSync(raw, { level: 9 })
        if (gz.length < raw.length) {
          writeFileSync(full + '.gz', gz)
          unlinkSync(full)
        }
      }
    },
  }
}

/*
 * Build-only import redirects for narrow out-of-scope consumers:
 * 1. glyphs.tsx and status.tsx only access core Chinese fallback keys (kind* and health*) from './locales/zh'.
 *    Redirecting them to zh-core-compat.ts avoids bundling the 4 lazy locale namespaces on initial boot.
 * 2. Eager badge-only consumers (Board, side, rail, relations, VisitorBar, External) only import Avatar/byOwner
 *    from './avatar'. Redirecting them to AvatarBadge.tsx prevents eager preloading of AvatarPicker/critters/shrinkAvatar.
 */
function redirectLeanBootImports() {
  const compatLocaleTarget = resolve(import.meta.dirname, 'src/locales/zh-core-compat.ts').replace(/\\/g, '/')
  const avatarBadgeTarget = resolve(import.meta.dirname, 'src/AvatarBadge.tsx').replace(/\\/g, '/')
  const coreLocaleImporters = new Set(['/src/glyphs.tsx', '/src/status.tsx'])
  const avatarBadgeImporters = new Set([
    '/src/Board.tsx',
    '/src/External.tsx',
    '/src/VisitorBar.tsx',
    '/src/rail.tsx',
    '/src/relations.tsx',
    '/src/side.tsx',
  ])
  return {
    name: 'lgmon-lean-boot-imports',
    apply: 'build' as const,
    enforce: 'pre' as const,
    resolveId(source: string, importer?: string) {
      if (!importer) return null
      const normalized = importer.replace(/\\/g, '/')
      if (source === './locales/zh') {
        for (const suffix of coreLocaleImporters) {
          if (normalized.endsWith(suffix)) return compatLocaleTarget
        }
      }
      if (source === './avatar') {
        for (const suffix of avatarBadgeImporters) {
          if (normalized.endsWith(suffix)) return avatarBadgeTarget
        }
      }
      return null
    },
  }
}

export default defineConfig({
  plugins: [redirectLeanBootImports(), precompressEmbeddedAssets()],
  server: { proxy: { '/api': { target: 'http://127.0.0.1:7444' } } },
  build: {
    target: 'es2022',
    assetsInlineLimit(filePath) {
      // Keep bundled avatar images as separate static assets instead of inlining base64 into boot JS.
      if (/[\\/]src[\\/]avatars[\\/]/.test(filePath)) return false
      return undefined
    },
    rollupOptions: {
      output: {
        banner: '/*! lgmon — Copyright (c) 2026 LFen (https://lfen.ink) | https://github.com/LFenX/lg-monitor */',
        manualChunks(id) {
          if (/[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/.test(id)) {
            return 'react-vendor'
          }
          return undefined
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts', './src/test/i18n-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    testTimeout: 15_000,
    restoreMocks: true,
    clearMocks: true,
  },
})
