/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */
;(function () {
  var getItem = function (key) {
    try {
      return localStorage.getItem(key)
    } catch (e) {
      return null
    }
  }
  var parseJson = function (raw) {
    try {
      return raw ? JSON.parse(raw) : null
    } catch (e) {
      return null
    }
  }
  try {
    var root = document.documentElement
    var savedTheme = getItem('lgmon-theme')
    var prefersDark = false
    try {
      prefersDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
    } catch (e) {}
    var theme = savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : prefersDark ? 'dark' : 'light'
    root.dataset.theme = theme
    var dark = theme === 'dark'
    var meta = document.querySelector('meta[name="theme-color"]')

    var safeToken = /^[a-z0-9-]{1,32}$/i
    var unsafeCssVal = /[\\;{}]|(?:url|image-set|expression|src)\s*\(|@import/i
    var hasOwn = Object.prototype.hasOwnProperty

    // Strict allowlist matching ALL_MANAGED_CSS_KEYS in web/src/uidiy-theme.ts.
    var allowedVars = {
      '--accent': 1,
      '--accent-2': 1,
      '--accent-angle': 1,
      '--accent-grad': 1,
      '--accent-hover': 1,
      '--accent-soft': 1,
      '--accent-ink': 1,
      '--accent-ink-dark': 1,
      '--accent-glow': 1,
      '--on-accent': 1,
      '--on-accent-pill': 1,
      '--accent-depth-mix': 1,
      '--brand': 1,
      '--primary': 1,
      '--c1': 1,
      '--rail-active': 1,
      '--rail-active-ring': 1,
      '--btn-accent': 1,
      '--btn-accent-2': 1,
      '--btn-accent-angle': 1,
      '--btn-accent-grad': 1,
      '--btn-accent-hover': 1,
      '--btn-accent-soft': 1,
      '--btn-accent-ink': 1,
      '--btn-accent-glow': 1,
      '--btn-on-accent': 1,
      '--btn-depth-mix': 1,
      '--canvas': 1,
      '--canvas-2': 1,
      '--bg': 1,
      '--background': 1,
      '--side': 1,
      '--card': 1,
      '--raised': 1,
      '--surface-2': 1,
      '--elev': 1,
      '--line': 1,
      '--line-2': 1,
      '--border': 1,
      '--border-strong': 1,
      '--sep': 1,
      '--sep-2': 1,
      '--sans': 1,
      '--serif': 1,
      '--mono': 1,
    }

    var attrMap = {
      bg: 'bg',
      radius: 'radius',
      canvasAurora: 'canvasAurora',
      canvasTexture: 'canvasTexture',
      buttonColorMode: 'btnColor',
      buttonStyle: 'btnStyle',
      buttonShape: 'btnShape',
      shellStyle: 'shellStyle',
      cardStyle: 'cardStyle',
      cardStrip: 'cardStrip',
      navStyle: 'navStyle',
      inputStyle: 'inputStyle',
      tagStyle: 'tagStyle',
      tagShape: 'tagShape',
      controlStyle: 'controlStyle',
      tabStyle: 'tabStyle',
      tableStyle: 'tableStyle',
      inkTone: 'inkTone',
      fontFamily: 'font',
      elevation: 'elevation',
      motion: 'motion',
    }

    var parsed = parseJson(getItem('lgmon.appearance.v1'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (typeof parsed.accent === 'string' && parsed.accent !== 'terracotta' && safeToken.test(parsed.accent)) {
        root.dataset.accent = parsed.accent
      }
      if (typeof parsed.density === 'string' && parsed.density !== 'comfortable' && safeToken.test(parsed.density)) {
        root.dataset.density = parsed.density
      }
      for (var k in attrMap) {
        if (hasOwn.call(attrMap, k) && hasOwn.call(parsed, k) && typeof parsed[k] === 'string' && safeToken.test(parsed[k])) {
          root.dataset[attrMap[k]] = parsed[k]
        }
      }
      var pv = parseJson(getItem('lgmon.appearance.vars.v1'))
      var modeVars = pv && typeof pv === 'object' && !Array.isArray(pv) ? (dark ? pv.dark : pv.light) : null
      if (modeVars && typeof modeVars === 'object' && !Array.isArray(modeVars)) {
        for (var v in allowedVars) {
          if (
            hasOwn.call(allowedVars, v) &&
            hasOwn.call(modeVars, v) &&
            typeof modeVars[v] === 'string' &&
            modeVars[v].length <= 256 &&
            !unsafeCssVal.test(modeVars[v])
          ) {
            root.style.setProperty(v, modeVars[v])
          }
        }
      }
    } else {
      var density = getItem('lgmon-density')
      if (density === 'compact' || density === 'spacious') root.dataset.density = density
      var accent = getItem('lgmon-accent')
      if (accent === 'ocean' || accent === 'forest' || accent === 'indigo' || accent === 'amber') {
        root.dataset.accent = accent
      }
    }

    var bgColor = (root.style.getPropertyValue('--bg') || (dark ? '#262624' : '#faf9f5')).trim()
    var accentColor = (root.style.getPropertyValue('--accent') || (dark ? '#d97757' : '#b85332')).trim()
    var onAccentColor = (root.style.getPropertyValue('--on-accent') || (dark ? '#14161f' : '#ffffff')).trim()
    var hexRe = /^#[0-9a-f]{6}$/i
    if (!hexRe.test(bgColor)) bgColor = dark ? '#262624' : '#faf9f5'
    if (!hexRe.test(accentColor)) accentColor = dark ? '#d97757' : '#b85332'
    if (!hexRe.test(onAccentColor)) onAccentColor = dark ? '#14161f' : '#ffffff'
    if (meta) {
      meta.setAttribute('content', bgColor)
    }
    try {
      var iconLink = document.querySelector('link[rel="icon"]')
      if (iconLink) {
        var fill = encodeURIComponent(accentColor)
        var bar = encodeURIComponent(onAccentColor)
        iconLink.setAttribute(
          'href',
          "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='" +
            fill +
            "'/%3E%3Crect x='7' y='9.5' width='3' height='13' rx='1.5' fill='" +
            bar +
            "' opacity='.42'/%3E%3Crect x='12' y='9.5' width='3' height='13' rx='1.5' fill='" +
            bar +
            "' opacity='.6'/%3E%3Crect x='17' y='9.5' width='3' height='13' rx='1.5' fill='" +
            bar +
            "' opacity='.8'/%3E%3Crect x='22' y='9.5' width='3' height='13' rx='1.5' fill='" +
            bar +
            "'/%3E%3C/svg%3E",
        )
      }
    } catch (e) {}
    try {
      if (window.lgmonAndroid && window.LgmonAndroid) {
        if (typeof window.LgmonAndroid.setAppearance === 'function') {
          window.LgmonAndroid.setAppearance(theme, bgColor, accentColor, onAccentColor)
        } else if (typeof window.LgmonAndroid.setTheme === 'function') {
          window.LgmonAndroid.setTheme(theme, bgColor)
        }
      }
      if (window.lgmonLauncher && window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
        window.chrome.webview.postMessage(
          JSON.stringify({ type: 'theme', theme: theme, bg: bgColor, accent: accentColor, onAccent: onAccentColor }),
        )
      }
    } catch (e) {}

    var lang = getItem('lgmon-lang')
    if (typeof lang === 'string' && lang.trim().toLowerCase().indexOf('en') === 0) root.lang = 'en'
  } catch (e) {}
})()
