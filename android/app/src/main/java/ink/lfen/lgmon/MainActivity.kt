package ink.lfen.lgmon

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.FileProvider
import androidx.core.graphics.ColorUtils
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.Locale
import com.google.android.material.button.MaterialButton
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI

class MainActivity : AppCompatActivity() {

    private lateinit var prefs: LgmonPrefs
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var loadingOverlay: LinearLayout
    private lateinit var loadingTitle: TextView
    private lateinit var loadingProgress: ProgressBar
    private lateinit var loadingSub: TextView
    private lateinit var errorOverlay: LinearLayout
    private lateinit var errorTitle: TextView
    private lateinit var errorDetail: TextView
    private lateinit var btnRetry: MaterialButton
    private lateinit var btnSwitchLocal: MaterialButton

    private val mainHandler = Handler(Looper.getMainLooper())
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var docStartScript: ScriptHandler? = null

    private var activeOrigin: String = ""
    private var loadedBaseUrl: String = ""
    private var pendingRouteHash: String = ""
    private var firstFrameReady: Boolean = false
    private var currentThemeDark: Boolean = false
    private var currentBgHex: String = "#faf9f5"
    private var lastAppliedThemeKey: String = ""
    private var lastAppliedAccentKey: String = ""
    private var lastBackPressAt: Long = 0L
    @Volatile
    private var isActivityResumed: Boolean = false

    private var insetTopDp: Float = 0f
    private var insetBottomDp: Float = 0f
    private var insetLeftDp: Float = 0f
    private var insetRightDp: Float = 0f
    private var imeVisible: Boolean = false
    private var lastPushedInsetsKey: String = ""

    private val engineListener: (EngineState) -> Unit = { state ->
        mainHandler.post { onEngineStateChanged(state) }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileChooserCallback
        fileChooserCallback = null
        if (cb == null) return@registerForActivityResult
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        cb.onReceiveValue(uris)
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        notifyHostChanged()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        val splashStart = System.currentTimeMillis()
        splash.setKeepOnScreenCondition {
            !firstFrameReady && (System.currentTimeMillis() - splashStart) < 2200L
        }

        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = LgmonPrefs(this)
        currentThemeDark = isSystemNightMode()
        applySystemBars(currentThemeDark, if (currentThemeDark) "#262624" else "#faf9f5")

        rootContainer = findViewById(R.id.root_container)
        webView = findViewById(R.id.webview)
        loadingOverlay = findViewById(R.id.loading_overlay)
        loadingTitle = findViewById(R.id.loading_title)
        loadingProgress = findViewById(R.id.loading_progress)
        loadingSub = findViewById(R.id.loading_sub)
        errorOverlay = findViewById(R.id.error_overlay)
        errorTitle = findViewById(R.id.error_title)
        errorDetail = findViewById(R.id.error_detail)
        btnRetry = findViewById(R.id.btn_retry)
        btnSwitchLocal = findViewById(R.id.btn_switch_local)

        extractRouteFromIntent(intent)
        setupInsets()
        setupWebView()
        setupBackNavigation()

        btnRetry.setOnClickListener {
            showLoading()
            if (prefs.mode == LgmonPrefs.MODE_REMOTE && prefs.remoteUrl.isNotBlank()) {
                loadTarget(prefs.remoteUrl, forceReload = true)
            } else {
                LgmonEngine.restart(this)
            }
        }
        btnSwitchLocal.setOnClickListener {
            switchToLocal()
        }

        LgmonEngine.addListener(engineListener)
        bootActiveMode()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractRouteFromIntent(intent)
        applyPendingRouteIfLoaded()
    }

    override fun onResume() {
        super.onResume()
        isActivityResumed = true
        webView.onResume()
        notifyHostChanged()
        if (prefs.mode == LgmonPrefs.MODE_LOCAL) {
            if (LgmonEngine.state is EngineState.Idle || LgmonEngine.state is EngineState.Failed) {
                bootActiveMode()
            }
        }
        ApkUpdater.resumePendingInstall(this) { json ->
            emitUpdateEvent(json)
        }
    }

    override fun onPause() {
        isActivityResumed = false
        super.onPause()
        webView.onPause()
    }

    override fun onDestroy() {
        LgmonEngine.removeListener(engineListener)
        mainHandler.removeCallbacksAndMessages(null)
        docStartScript?.remove()
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        webView.removeJavascriptInterface("LgmonAndroid")
        webView.destroy()
        super.onDestroy()
    }

    private fun extractRouteFromIntent(intent: Intent?) {
        val hash = intent?.getStringExtra(LgmonNotifications.EXTRA_ROUTE_HASH)?.trim().orEmpty()
        if (hash.startsWith("#/")) {
            pendingRouteHash = hash
        }
    }

    private fun isSystemNightMode(): Boolean {
        val mask = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return mask == Configuration.UI_MODE_NIGHT_YES
    }

    private fun parseOpaqueHexColor(raw: String?): Int? {
        val clean = raw?.trim().orEmpty()
        if (!HEX6_REGEX.matches(clean)) return null
        return runCatching { Color.parseColor(clean) }.getOrNull()
    }

    private fun applySystemBars(dark: Boolean, bgHex: String?) {
        if (isFinishing || isDestroyed) return
        val defaultHex = if (dark) "#262624" else "#faf9f5"
        val cleanBg = bgHex?.trim().orEmpty()
        val parsed = parseOpaqueHexColor(cleanBg)
        val normalizedBg = if (parsed != null) cleanBg else defaultHex
        val key = "$dark|$normalizedBg"
        if (::webView.isInitialized && key == lastAppliedThemeKey) return
        if (::webView.isInitialized) {
            lastAppliedThemeKey = key
        }
        currentThemeDark = dark
        val resolvedBg = parsed ?: Color.parseColor(defaultHex)
        currentBgHex = normalizedBg
        val textPrimary = Color.parseColor(if (dark) "#FAF9F5" else "#141413")
        val textMuted = Color.parseColor(if (dark) "#BFBCB3" else "#5E5D57")
        val lineColor = Color.parseColor(if (dark) "#3D3D39" else "#E8E6DC")
        window.decorView.setBackgroundColor(resolvedBg)
        if (::rootContainer.isInitialized) {
            rootContainer.setBackgroundColor(resolvedBg)
        }
        if (::loadingOverlay.isInitialized) {
            loadingOverlay.setBackgroundColor(resolvedBg)
        }
        if (::loadingTitle.isInitialized) {
            loadingTitle.setTextColor(textPrimary)
        }
        if (::loadingSub.isInitialized) {
            loadingSub.setTextColor(textMuted)
        }
        if (::errorOverlay.isInitialized) {
            errorOverlay.setBackgroundColor(resolvedBg)
        }
        if (::errorTitle.isInitialized) {
            errorTitle.setTextColor(textPrimary)
        }
        if (::errorDetail.isInitialized) {
            errorDetail.setTextColor(textMuted)
        }
        if (::btnSwitchLocal.isInitialized) {
            btnSwitchLocal.setTextColor(textPrimary)
            btnSwitchLocal.strokeColor = ColorStateList.valueOf(lineColor)
        }
        if (::webView.isInitialized) {
            webView.setBackgroundColor(resolvedBg)
        }
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // Prevent Android 10–16 from drawing a dark contrast scrim over light 3-button nav bars.
            window.isNavigationBarContrastEnforced = false
        }
    }

    private fun applyNativeAccent(accentHex: String?, onAccentHex: String?) {
        if (isFinishing || isDestroyed) return
        val accent = parseOpaqueHexColor(accentHex) ?: return
        val onAccent = parseOpaqueHexColor(onAccentHex) ?: if (ColorUtils.calculateLuminance(accent) > 0.45) {
            Color.parseColor("#14161F")
        } else {
            Color.WHITE
        }
        val key = "$accent|$onAccent"
        if (key == lastAppliedAccentKey) return
        lastAppliedAccentKey = key
        if (::loadingProgress.isInitialized) {
            loadingProgress.indeterminateTintList = ColorStateList.valueOf(accent)
        }
        if (::btnRetry.isInitialized) {
            btnRetry.backgroundTintList = ColorStateList.valueOf(accent)
            btnRetry.setTextColor(onAccent)
        }
    }

    private fun setupInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val sys = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density.coerceAtLeast(1f)

            val nextImeVisible = ime.bottom > sys.bottom + (40 * density).toInt()
            val nextTop = sys.top / density
            val nextBottom = if (nextImeVisible) 0f else sys.bottom / density
            val nextLeft = sys.left / density
            val nextRight = sys.right / density

            imeVisible = nextImeVisible
            insetTopDp = nextTop
            insetBottomDp = nextBottom
            insetLeftDp = nextLeft
            insetRightDp = nextRight

            // In edge-to-edge mode, pad bottom by IME height when the soft keyboard is open so
            // WebView shrinks cleanly above the keyboard without obscuring Bohemia or inputs.
            val bottomPad = if (imeVisible) ime.bottom else 0
            if (view.paddingBottom != bottomPad) {
                view.setPadding(0, 0, 0, bottomPad)
            }
            val insetKey = String.format(Locale.US, "%.1f|%.1f|%.1f|%.1f|%s", nextTop, nextBottom, nextLeft, nextRight, nextImeVisible)
            if (insetKey != lastPushedInsetsKey) {
                lastPushedInsetsKey = insetKey
                if (::webView.isInitialized) {
                    webView.post { pushInsetsToWebView() }
                }
            }
            windowInsets
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun buildInsetScript(): String {
        val top = String.format(Locale.US, "%.2fpx", insetTopDp)
        val bottom = String.format(Locale.US, "%.2fpx", insetBottomDp)
        val left = String.format(Locale.US, "%.2fpx", insetLeftDp)
        val right = String.format(Locale.US, "%.2fpx", insetRightDp)
        return """
            (function(){
              var r = document.documentElement;
              if (!r) return;
              r.dataset.android = '1';
              r.style.setProperty('--android-inset-top', '$top');
              r.style.setProperty('--android-inset-bottom', '$bottom');
              r.style.setProperty('--android-inset-left', '$left');
              r.style.setProperty('--android-inset-right', '$right');
            })();
        """.trimIndent()
    }

    private fun pushInsetsToWebView() {
        if (!::webView.isInitialized) return
        webView.evaluateJavascript(buildInsetScript(), null)
    }

    private fun buildBootstrapScript(): String {
        val isLocal = prefs.mode == LgmonPrefs.MODE_LOCAL
        val tokenJson = if (isLocal && prefs.localAdminToken.isNotBlank()) {
            JSONObject.quote(prefs.localAdminToken)
        } else {
            "''"
        }
        val top = String.format(Locale.US, "%.2fpx", insetTopDp)
        val bottom = String.format(Locale.US, "%.2fpx", insetBottomDp)
        val left = String.format(Locale.US, "%.2fpx", insetLeftDp)
        val right = String.format(Locale.US, "%.2fpx", insetRightDp)
        return """
            (function(){
              window.lgmonAndroid = true;
              var applyAttrs = function() {
                var r = document.documentElement;
                if (!r) return;
                r.dataset.android = '1';
                r.style.setProperty('--android-inset-top', '$top');
                r.style.setProperty('--android-inset-bottom', '$bottom');
                r.style.setProperty('--android-inset-left', '$left');
                r.style.setProperty('--android-inset-right', '$right');
              };
              applyAttrs();
              document.addEventListener('DOMContentLoaded', applyAttrs);
              try {
                var tok = $tokenJson;
                if (tok && (location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
                  if (!localStorage.getItem('lgmon-token-keep')) {
                    localStorage.setItem('lgmon-token-keep', tok);
                  }
                }
              } catch (e) {}
            })();
        """.trimIndent()
    }

    private fun refreshDocumentStartScript() {
        docStartScript?.remove()
        docStartScript = null
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching {
                docStartScript = WebViewCompat.addDocumentStartJavaScript(
                    webView,
                    buildBootstrapScript(),
                    setOf("*"),
                )
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.setBackgroundColor(
            Color.parseColor(if (currentThemeDark) "#262624" else "#faf9f5")
        )
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            textZoom = 100
        }

        webView.addJavascriptInterface(AndroidWebBridge(), "LgmonAndroid")
        refreshDocumentStartScript()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url?.toString().orEmpty()
                if (target.isBlank()) return false
                val targetOrigin = originOf(target)
                if (activeOrigin.isNotEmpty() && targetOrigin.equals(activeOrigin, ignoreCase = true)) {
                    return false
                }
                openExternalUrl(target)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                view.evaluateJavascript(buildBootstrapScript(), null)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                view.evaluateJavascript(buildInsetScript(), null)
                firstFrameReady = true
                loadingOverlay.visibility = View.GONE
                errorOverlay.visibility = View.GONE
                applyPendingRouteIfLoaded()
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) {
                    val desc = error.description?.toString().orEmpty().ifBlank { "网络连接失败" }
                    showError(desc)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                val href = view.hitTestResult.extra
                if (!href.isNullOrBlank()) {
                    openExternalUrl(href)
                    return false
                }
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                val temp = WebView(this@MainActivity).apply {
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(v: WebView, req: WebResourceRequest): Boolean {
                            openExternalUrl(req.url.toString())
                            v.destroy()
                            return true
                        }
                    }
                }
                transport.webView = temp
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                val intent = runCatching { fileChooserParams.createIntent() }.getOrElse {
                    Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    }
                }
                return runCatching {
                    fileChooserLauncher.launch(intent)
                    true
                }.getOrElse {
                    fileChooserCallback = null
                    false
                }
            }
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (errorOverlay.visibility == View.VISIBLE || loadingOverlay.visibility == View.VISIBLE) {
                    finish()
                    return
                }
                webView.evaluateJavascript(
                    "typeof window.__lgmonAndroidBack === 'function' ? window.__lgmonAndroidBack() : false"
                ) { result ->
                    if (result == "true") return@evaluateJavascript
                    val now = System.currentTimeMillis()
                    if (now - lastBackPressAt <= 2000L) {
                        finish()
                    } else {
                        lastBackPressAt = now
                        Toast.makeText(this@MainActivity, R.string.back_exit_hint, Toast.LENGTH_SHORT).show()
                    }
                }
            }
        })
    }

    private fun bootActiveMode() {
        if (prefs.mode == LgmonPrefs.MODE_REMOTE && prefs.remoteUrl.isNotBlank()) {
            loadingSub.setText(R.string.remote_loading_sub)
            showLoading()
            loadTarget(prefs.remoteUrl, forceReload = false)
            return
        }
        loadingSub.setText(R.string.loading_sub)
        if (prefs.backgroundServiceEnabled) {
            LgmonService.start(this)
        } else {
            LgmonEngine.ensureStarted(this)
        }
        onEngineStateChanged(LgmonEngine.state)
    }

    private fun onEngineStateChanged(state: EngineState) {
        if (prefs.mode == LgmonPrefs.MODE_REMOTE && prefs.remoteUrl.isNotBlank()) return
        when (state) {
            is EngineState.Idle, is EngineState.Starting -> {
                if (loadedBaseUrl.isEmpty()) showLoading()
            }
            is EngineState.Running -> {
                loadTarget(state.url, forceReload = false)
            }
            is EngineState.Failed -> {
                val detail = buildString {
                    append(state.message)
                    val lastLine = state.logs.lineSequence().lastOrNull { it.isNotBlank() }
                    if (!lastLine.isNullOrBlank()) {
                        append("\n\n")
                        append(lastLine.take(180))
                    }
                }
                showError(detail)
            }
        }
    }

    private fun loadTarget(baseUrl: String, forceReload: Boolean) {
        val clean = baseUrl.trim().trimEnd('/')
        if (clean.isEmpty()) return
        val targetOrigin = originOf(clean)
        if (!forceReload && loadedBaseUrl.equals(clean, ignoreCase = true)) {
            applyPendingRouteIfLoaded()
            return
        }
        activeOrigin = targetOrigin
        loadedBaseUrl = clean
        refreshDocumentStartScript()
        val route = pendingRouteHash.ifBlank { "#/" }
        pendingRouteHash = ""
        webView.loadUrl("$clean/$route")
    }

    private fun applyPendingRouteIfLoaded() {
        val route = pendingRouteHash
        if (route.isBlank() || loadedBaseUrl.isEmpty()) return
        pendingRouteHash = ""
        val quoted = JSONObject.quote(route)
        webView.evaluateJavascript("window.location.hash = $quoted;", null)
    }

    private fun showLoading() {
        loadingOverlay.visibility = View.VISIBLE
        errorOverlay.visibility = View.GONE
    }

    private fun showError(detail: String) {
        firstFrameReady = true
        loadingOverlay.visibility = View.GONE
        errorOverlay.visibility = View.VISIBLE
        errorDetail.text = detail
        btnSwitchLocal.visibility =
            if (prefs.mode == LgmonPrefs.MODE_REMOTE) View.VISIBLE else View.GONE
    }

    private fun switchToLocal() {
        prefs.mode = LgmonPrefs.MODE_LOCAL
        loadedBaseUrl = ""
        showLoading()
        loadingSub.setText(R.string.loading_sub)
        if (prefs.backgroundServiceEnabled) {
            LgmonService.start(this)
        } else {
            LgmonEngine.ensureStarted(this)
        }
        val runningUrl = LgmonEngine.currentUrl
        if (!runningUrl.isNullOrBlank()) {
            loadTarget(runningUrl, forceReload = true)
        }
    }

    private fun switchToRemote(url: String, name: String): Boolean {
        val clean = url.trim().trimEnd('/')
        val origin = originOf(clean)
        if (origin.isEmpty()) return false
        prefs.upsertSavedHost(origin, name.ifBlank { origin })
        prefs.remoteUrl = origin
        prefs.remoteName = name.ifBlank { origin }
        prefs.mode = LgmonPrefs.MODE_REMOTE
        loadedBaseUrl = ""
        showLoading()
        loadingSub.setText(R.string.remote_loading_sub)
        loadTarget(origin, forceReload = true)
        return true
    }

    private fun openExternalUrl(rawUrl: String) {
        val uri = runCatching { Uri.parse(rawUrl) }.getOrNull() ?: return
        val scheme = uri.scheme?.lowercase().orEmpty()
        if (scheme != "http" && scheme != "https") return
        val bg = parseOpaqueHexColor(currentBgHex)
            ?: Color.parseColor(if (currentThemeDark) "#262624" else "#faf9f5")
        val customTabs = CustomTabsIntent.Builder()
            .setDefaultColorSchemeParams(
                CustomTabColorSchemeParams.Builder().setToolbarColor(bg).build()
            )
            .setShowTitle(true)
            .build()
        runCatching {
            customTabs.launchUrl(this, uri)
        }.onFailure {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
        }
    }

    private fun triggerHaptic(kind: String) {
        val code = when (kind) {
            "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.CONFIRM
            } else {
                HapticFeedbackConstants.VIRTUAL_KEY
            }
            "warn" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.REJECT
            } else {
                HapticFeedbackConstants.LONG_PRESS
            }
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        rootContainer.performHapticFeedback(code)
    }

    private fun notifyHostChanged() {
        if (!::webView.isInitialized) return
        webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('lgmon-android-host'));", null)
    }

    private fun emitUpdateEvent(jsonPayload: String) {
        mainHandler.post {
            if (!::webView.isInitialized) return@post
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('lgmon-android-update', { detail: $jsonPayload }));",
                null,
            )
        }
    }

    private fun originOf(rawUrl: String): String {
        return runCatching {
            val uri = URI(rawUrl.trim())
            val scheme = uri.scheme?.lowercase().orEmpty()
            val host = uri.host?.lowercase().orEmpty()
            if ((scheme != "http" && scheme != "https") || host.isEmpty()) return ""
            val port = uri.port
            val defaultPort = (scheme == "http" && port == 80) || (scheme == "https" && port == 443)
            if (port > 0 && !defaultPort) "$scheme://$host:$port" else "$scheme://$host"
        }.getOrDefault("")
    }

    inner class AndroidWebBridge {
        @JavascriptInterface
        fun getHostInfo(): String {
            val saved = JSONArray()
            for (h in prefs.getSavedHosts()) {
                saved.put(
                    JSONObject().apply {
                        put("url", h.url)
                        put("name", h.name)
                        put("lastUsedAt", h.lastUsedAt)
                    }
                )
            }
            return JSONObject().apply {
                put("version", BuildConfig.VERSION_NAME)
                put("versionCode", BuildConfig.VERSION_CODE)
                put("sdkInt", Build.VERSION.SDK_INT)
                put("deviceModel", LgmonEngine.formatDeviceModel())
                put("mode", prefs.mode)
                put("serverUrl", if (prefs.mode == LgmonPrefs.MODE_REMOTE) prefs.remoteUrl else loadedBaseUrl)
                put("serverName", if (prefs.mode == LgmonPrefs.MODE_REMOTE) prefs.remoteName else LgmonEngine.formatDeviceModel())
                put("backgroundService", prefs.backgroundServiceEnabled)
                put("localMonitorEnabled", prefs.localMonitorEnabled)
                put("notificationsGranted", LgmonNotifications.hasPostPermission(this@MainActivity))
                put("savedHosts", saved)
            }.toString()
        }

        @JavascriptInterface
        fun setTheme(theme: String?, bgHex: String?) {
            mainHandler.post {
                if (isFinishing || isDestroyed) return@post
                applySystemBars(theme.equals("dark", ignoreCase = true), bgHex)
            }
        }

        @JavascriptInterface
        fun setAppearance(theme: String?, bgHex: String?, accentHex: String?, onAccentHex: String?) {
            mainHandler.post {
                if (isFinishing || isDestroyed) return@post
                applySystemBars(theme.equals("dark", ignoreCase = true), bgHex)
                applyNativeAccent(accentHex, onAccentHex)
            }
        }

        @JavascriptInterface
        fun setHealthSummary(down: Int, total: Int, summary: String) {
            if (prefs.mode == LgmonPrefs.MODE_LOCAL && prefs.backgroundServiceEnabled) {
                LgmonService.updateSummary(this@MainActivity, summary, down > 0)
            }
        }

        @JavascriptInterface
        fun haptic(kind: String) {
            mainHandler.post { triggerHaptic(kind) }
        }

        @JavascriptInterface
        fun openExternal(url: String) {
            mainHandler.post { openExternalUrl(url) }
        }

        @JavascriptInterface
        fun copyText(text: String): Boolean {
            return runCatching {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("lgmon", text))
                true
            }.getOrDefault(false)
        }

        @JavascriptInterface
        fun readClipboard(): String {
            return runCatching {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip ?: return@runCatching ""
                if (clip.itemCount <= 0) return@runCatching ""
                clip.getItemAt(0).coerceToText(this@MainActivity)?.toString()?.trim().orEmpty()
            }.getOrDefault("")
        }

        @JavascriptInterface
        fun setLocalMonitorEnabled(enabled: Boolean): Boolean {
            prefs.localMonitorEnabled = enabled
            mainHandler.post { notifyHostChanged() }
            return true
        }

        @JavascriptInterface
        fun saveTextFile(filename: String, content: String, mime: String): Boolean {
            if (content.length > 10 * 1024 * 1024) return false
            val safeName = filename
                .replace(Regex("[^0-9A-Za-z._\\-\\u4e00-\\u9fa5]"), "_")
                .trim('_')
                .ifEmpty { "lgmon-export.txt" }
            return runCatching {
                val dir = File(cacheDir, "exports").apply { mkdirs() }
                // Prune older exports so cache never grows unbounded.
                dir.listFiles()?.sortedByDescending { it.lastModified() }?.drop(10)?.forEach { it.delete() }
                val outFile = File(dir, safeName)
                outFile.writeText(content, Charsets.UTF_8)
                val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", outFile)
                val share = Intent(Intent.ACTION_SEND).apply {
                    type = mime.substringBefore(';').ifBlank { "text/plain" }
                    putExtra(Intent.EXTRA_STREAM, uri)
                    putExtra(Intent.EXTRA_TITLE, safeName)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                mainHandler.post {
                    startActivity(Intent.createChooser(share, getString(R.string.export_share_title)))
                }
                true
            }.getOrDefault(false)
        }

        @JavascriptInterface
        fun setBackgroundService(enabled: Boolean): Boolean {
            prefs.backgroundServiceEnabled = enabled
            mainHandler.post {
                if (enabled && prefs.mode == LgmonPrefs.MODE_LOCAL) {
                    LgmonService.start(this@MainActivity)
                } else {
                    LgmonService.stop(this@MainActivity)
                }
                notifyHostChanged()
            }
            return true
        }

        @JavascriptInterface
        fun openNotificationSettings() {
            mainHandler.post {
                val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                }
                runCatching { startActivity(intent) }
            }
        }

        @JavascriptInterface
        fun requestNotificationPermission() {
            mainHandler.post {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    openNotificationSettings()
                }
            }
        }

        @JavascriptInterface
        fun switchToLocalMode() {
            mainHandler.post { switchToLocal() }
        }

        @JavascriptInterface
        fun switchToRemoteHost(url: String, name: String): Boolean {
            val cleanOrigin = originOf(url)
            if (cleanOrigin.isEmpty()) return false
            mainHandler.post { switchToRemote(cleanOrigin, name) }
            return true
        }

        @JavascriptInterface
        fun removeSavedHost(url: String): Boolean {
            prefs.removeSavedHost(url)
            mainHandler.post { notifyHostChanged() }
            return true
        }

        @JavascriptInterface
        fun startApkUpdate(downloadUrl: String, sha256: String, version: String): Boolean {
            return ApkUpdater.startUpdate(
                context = this@MainActivity,
                downloadUrl = downloadUrl,
                expectedSha256 = sha256,
                version = version,
                isForeground = { isActivityResumed },
            ) { json ->
                emitUpdateEvent(json)
            }
        }

        @JavascriptInterface
        fun getUpdateState(): String = ApkUpdater.currentStateJson()

        @JavascriptInterface
        fun restartLocalEngine(): Boolean {
            if (prefs.mode != LgmonPrefs.MODE_LOCAL) return false
            mainHandler.post {
                loadedBaseUrl = ""
                showLoading()
                LgmonEngine.restart(this@MainActivity)
            }
            return true
        }

        @JavascriptInterface
        fun clearWebCache() {
            mainHandler.post {
                webView.clearCache(true)
            }
        }
    }

    companion object {
        private val HEX6_REGEX = Regex("^#[0-9a-fA-F]{6}$")
    }
}
