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

export default defineConfig({
  plugins: [precompressEmbeddedAssets()],
  server: { proxy: { '/api': { target: 'http://127.0.0.1:7444' } } },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        banner: '/*! lgmon — Copyright (c) 2026 LFen (https://lfen.ink) | https://github.com/LFenX/lg-monitor */',
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    clearMocks: true,
  },
})
