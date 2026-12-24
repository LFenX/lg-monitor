/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { preloadTestLocales } from '../i18n'
import { en } from '../locales/en'
import { zh } from '../locales/zh'

// Preload full catalogs in Vitest so synchronous unit tests resolve every namespace cleanly.
// Tests verifying dynamic chunk/namespace loading reset the loader explicitly via resetLocaleLoaderForTest
// or resetLocaleNamespacesForTest.
preloadTestLocales(zh, en)
