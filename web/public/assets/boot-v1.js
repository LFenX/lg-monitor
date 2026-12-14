/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */
;(function () {
  try {
    var root = document.documentElement
    var savedTheme = localStorage.getItem('lgmon-theme')
    var theme =
      savedTheme === 'light' || savedTheme === 'dark'
        ? savedTheme
        : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
    root.dataset.theme = theme
    var meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#262624' : '#faf9f5')
    var density = localStorage.getItem('lgmon-density')
    if (density === 'compact' || density === 'spacious') root.dataset.density = density
    var accent = localStorage.getItem('lgmon-accent')
    if (accent === 'ocean' || accent === 'forest' || accent === 'indigo' || accent === 'amber') {
      root.dataset.accent = accent
    }
    var lang = localStorage.getItem('lgmon-lang')
    if (lang === 'en') root.lang = 'en'
  } catch (e) {}
})()
