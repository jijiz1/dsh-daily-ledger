window.__ModuleLoader__.load({
  id: "dsh-daily-ledger",
  factory: () => {
    var module = { exports: {} }
    var exports = module.exports

    var STORAGE_KEY = "dsh-daily-ledger-ui-v1"
    var DEFAULT_BACKGROUND = "linear-gradient(145deg, #13233f 0%, #1f3159 42%, #22385d 100%)"
    var PRESETS = [
      { id: "midnight", label: "深海", value: DEFAULT_BACKGROUND },
      { id: "violet", label: "紫霞", value: "linear-gradient(145deg, #2d174d 0%, #5a2a72 52%, #263a73 100%)" },
      { id: "forest", label: "森林", value: "linear-gradient(145deg, #0d302b 0%, #165044 55%, #273b35 100%)" },
      { id: "sunset", label: "日落", value: "linear-gradient(145deg, #54273b 0%, #9b4f5f 48%, #d07b62 100%)" }
    ]

    var state = {
      loading: true,
      error: "",
      data: null,
      saving: false,
      dataSignature: "",
      animateOpen: true,
      suppressToggleUntil: 0
    }
    var prefs = loadPrefs()
    var root = null
    var styleTag = null
    var refreshTimer = null
    var drag = null

    function loadPrefs() {
      var fallback = {
        open: true,
        tab: "today",
        days: 7,
        currency: "CNY",
        background: DEFAULT_BACKGROUND,
        backgroundKind: "preset",
        backgroundName: "",
        opacity: 0.82,
        position: null
      }
      try {
        var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null")
        return saved && typeof saved === "object" ? Object.assign(fallback, saved) : fallback
      } catch {
        return fallback
      }
    }

    function savePrefs() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)) } catch {}
    }

    function escapeHtml(value) {
      return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;")
    }

    function compactNumber(value) {
      return new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 }).format(value || 0)
    }

    function fullNumber(value) {
      return new Intl.NumberFormat("zh-CN").format(value || 0)
    }

    function money(value, symbol, currency) {
      if (value === null || value === undefined) return "未完整定价"
      var digits = value === 0 ? 2 : value < 0.0001 ? 8 : value < 0.01 ? 6 : 4
      return `${symbol}${Number(value).toFixed(digits)} ${currency}`
    }

    function totalMoney(total, symbol, currency) {
      if (!total) return `${symbol}0.00 ${currency}`
      if (total.cost !== null) return money(total.cost, symbol, currency)
      return `${money(total.pricedCost, symbol, currency)} + ${total.unpricedRequests} 次未定价`
    }

    function safeBackground(value) {
      var text = String(value || "").trim()
      if (/^#[0-9a-f]{3,8}$/i.test(text)) return text
      if (/^(linear|radial)-gradient\([^;{}]+\)$/i.test(text)) return text
      if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(text)) return `url(${JSON.stringify(text)}) center / cover no-repeat`
      try {
        var parsed = new URL(text)
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return `url(${JSON.stringify(parsed.href)}) center / cover no-repeat`
        }
      } catch {}
      return DEFAULT_BACKGROUND
    }

    async function api(path, body) {
      var response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body || {})
      })
      var payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || `请求失败 (${response.status})`)
      return payload
    }

    async function refresh() {
      var initial = state.data === null
      var previousError = state.error
      if (initial) {
        state.loading = true
        state.error = ""
        render()
      }
      try {
        var next = await api("/daily-ledger/state", { days: prefs.days, currency: prefs.currency })
        var signature = JSON.stringify(next)
        var changed = signature !== state.dataSignature
        state.data = next
        state.dataSignature = signature
        state.error = ""
        state.loading = false
        if (changed || initial || previousError) render()
      } catch (error) {
        state.error = error && error.message ? error.message : String(error)
        state.loading = false
        render()
      }
    }

    function icon(name) {
      var icons = {
        check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7"/></svg>',
        chart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V10m6 10V4m6 16v-7m4 7H2"/></svg>',
        palette: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18h1.2a1.8 1.8 0 0 0 0-3.6h-.5a1.7 1.7 0 0 1 0-3.4H15a6 6 0 0 0 6-6c0-3.1-4-5-9-5Z"/><circle cx="7.5" cy="10" r="1"/><circle cx="10" cy="6.8" r="1"/><circle cx="15" cy="7" r="1"/></svg>',
        close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>',
        refresh: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M18.5 12a7 7 0 0 0-12-4.8L4 9m2 6a7 7 0 0 0 12 1.8L20 15"/></svg>',
        flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3s1 4-2 6c-2-2-3-3-3-3s-4 4-2 9a6.3 6.3 0 0 0 12 0c1-4-2-7-5-12Z"/></svg>'
      }
      return icons[name] || ""
    }

    function tabButton(id, label, iconName) {
      return `<button class="dl-tab ${prefs.tab === id ? "is-active" : ""}" data-action="tab" data-tab="${id}" type="button">${icon(iconName)}<span>${label}</span></button>`
    }

    function metric(label, value, accent) {
      return `<div class="dl-metric ${accent ? "is-accent" : ""}"><span>${label}</span><strong>${value}</strong></div>`
    }

    function todayView(data) {
      var total = data.report.total
      var checked = data.checkIn.checkedToday
      var note = data.todayEntry && data.todayEntry.note ? data.todayEntry.note : ""
      return `
        <div class="dl-hero">
          <div>
            <span class="dl-kicker">今日预估消费</span>
            <div class="dl-amount">${escapeHtml(totalMoney(total, data.symbol, data.currency))}</div>
            <span class="dl-subtle">${fullNumber(total.totalTokens)} tokens · ${total.requests} 次调用</span>
          </div>
          <div class="dl-streak" title="当前连续打卡">
            ${icon("flame")}
            <strong>${data.checkIn.currentStreak}</strong><span>天</span>
          </div>
        </div>
        <div class="dl-metrics">
          ${metric("未缓存输入", compactNumber(total.uncachedInputTokens))}
          ${metric("缓存读取", compactNumber(total.cacheReadTokens), true)}
          ${metric("输出", compactNumber(total.outputTokens))}
        </div>
        <div class="dl-check-card ${checked ? "is-checked" : ""}">
          <div class="dl-check-head">
            <div class="dl-check-icon">${checked ? icon("check") : data.checkIn.currentStreak + 1}</div>
            <div><strong>${checked ? "今日已打卡" : "今天也记录一下"}</strong><span>累计 ${data.checkIn.totalDays} 天 · 最长连续 ${data.checkIn.longestStreak} 天</span></div>
          </div>
          <textarea class="dl-note" maxlength="500" rows="2" placeholder="写一句今天完成的事…">${escapeHtml(note)}</textarea>
          <button class="dl-primary" data-action="check-in" type="button" ${state.saving ? "disabled" : ""}>${state.saving ? "保存中…" : checked ? "更新今日备注" : "立即打卡"}</button>
        </div>`
    }

    function trendChart(days) {
      if (!days || days.length === 0) return '<div class="dl-empty">还没有用量记录</div>'
      var max = Math.max(...days.map((day) => day.totalTokens), 1)
      return `<div class="dl-chart">${days.map((day) => {
        var height = Math.max(6, Math.round(day.totalTokens / max * 72))
        return `<div class="dl-bar-wrap" title="${escapeHtml(day.date)} · ${fullNumber(day.totalTokens)} tokens"><div class="dl-bar-value">${compactNumber(day.totalTokens)}</div><div class="dl-bar" style="height:${height}px"></div><span>${escapeHtml(day.date.slice(5))}</span></div>`
      }).join("")}</div>`
    }

    function detailView(data) {
      var models = data.report.models || []
      return `
        <div class="dl-toolbar">
          <label>范围<select data-action="days"><option value="1" ${prefs.days === 1 ? "selected" : ""}>今天</option><option value="7" ${prefs.days === 7 ? "selected" : ""}>近 7 天</option><option value="30" ${prefs.days === 30 ? "selected" : ""}>近 30 天</option><option value="90" ${prefs.days === 90 ? "selected" : ""}>近 90 天</option></select></label>
          <label>币种<select data-action="currency"><option value="CNY" ${prefs.currency === "CNY" ? "selected" : ""}>CNY</option><option value="USD" ${prefs.currency === "USD" ? "selected" : ""}>USD</option></select></label>
          <button class="dl-icon-button" data-action="refresh" type="button" aria-label="刷新统计">${icon("refresh")}</button>
        </div>
        <div class="dl-section-title"><strong>每日趋势</strong><span>按总 tokens</span></div>
        ${trendChart(data.report.days)}
        <div class="dl-section-title"><strong>按模型</strong><span>${models.length} 个模型</span></div>
        <div class="dl-models">${models.length === 0 ? '<div class="dl-empty">插件启用后的新调用会显示在这里</div>' : models.map((model) => `
          <div class="dl-model-card">
            <div class="dl-model-head"><div><strong>${escapeHtml(model.model)}</strong><span>${escapeHtml(model.provider)}</span></div><b>${escapeHtml(totalMoney(model, data.symbol, data.currency))}</b></div>
            <div class="dl-model-tokens"><span>输入 ${compactNumber(model.uncachedInputTokens)}</span><span>缓存 ${compactNumber(model.cacheReadTokens)}</span><span>输出 ${compactNumber(model.outputTokens)}</span><span>推理 ${compactNumber(model.reasoningTokens)}</span></div>
          </div>`).join("")}</div>
        <div class="dl-pricing-note">价格表更新于 ${escapeHtml(data.pricingUpdatedAt)} · 未定价调用不会按 0 元处理</div>`
    }

    function styleView() {
      return `
        <div class="dl-section-title"><strong>漂浮窗背景</strong><span>只影响这个窗口</span></div>
        <div class="dl-presets">${PRESETS.map((preset) => `<button type="button" data-action="preset" data-value="${escapeHtml(preset.value)}" title="${preset.label}" style="background:${preset.value}"><span>${preset.label}</span></button>`).join("")}</div>
        <div class="dl-setting-row"><label>自定义纯色<input class="dl-color" type="color" data-action="color" value="${/^#[0-9a-f]{6}$/i.test(prefs.background) ? prefs.background : "#1f3159"}"></label></div>
        <div class="dl-setting-block">
          <label for="dl-bg-url">图片网址</label>
          <div class="dl-inline"><input id="dl-bg-url" class="dl-input" type="url" placeholder="https://…/background.jpg"><button type="button" data-action="url">应用</button></div>
        </div>
        <div class="dl-setting-block">
          <label>本地图片 <small>最大 2 MB，不会上传外网</small></label>
          <label class="dl-upload-button">
            <span class="dl-upload-icon">＋</span>
            <span><strong>${prefs.backgroundKind === "local-image" ? "更换本地图片" : "选择本地图片"}</strong><small>${escapeHtml(prefs.backgroundName || "PNG / JPG / WebP / GIF")}</small></span>
            <input type="file" data-action="file" accept="image/png,image/jpeg,image/webp,image/gif">
          </label>
        </div>
        <div class="dl-setting-block">
          <label for="dl-opacity">内容遮罩 <b>${Math.round(prefs.opacity * 100)}%</b></label>
          <input id="dl-opacity" class="dl-range" type="range" data-action="opacity" min="0.35" max="0.96" step="0.01" value="${prefs.opacity}">
        </div>
        <button class="dl-secondary" data-action="reset-style" type="button">恢复默认背景</button>
        <p class="dl-help">可拖动顶部标题栏改变位置；窗口位置与背景会自动记住。</p>`
    }

    function panelBody() {
      if (state.loading) return '<div class="dl-loading"><i></i><span>正在读取账本…</span></div>'
      if (state.error) return `<div class="dl-error"><strong>暂时无法读取账本</strong><span>${escapeHtml(state.error)}</span><button data-action="refresh" type="button">重试</button></div>`
      if (!state.data) return ""
      if (prefs.tab === "detail") return detailView(state.data)
      if (prefs.tab === "style") return styleView()
      return todayView(state.data)
    }

    function applyPanelBackground() {
      if (!root) return
      var panel = root.querySelector(".dl-panel")
      if (!panel) return
      panel.style.background = safeBackground(prefs.background)
      panel.style.setProperty("--dl-overlay", String(prefs.opacity))
    }

    function render() {
      if (!root) return
      var data = state.data
      var fabCost = data ? totalMoney(data.report.total, data.symbol, data.currency).split(" ")[0] : "账本"
      var checked = Boolean(data && data.checkIn.checkedToday)
      root.classList.toggle("is-open", prefs.open)
      root.classList.toggle("is-opening", prefs.open && state.animateOpen)
      root.innerHTML = `
        <button class="dl-fab" data-action="toggle" data-drag-handle type="button" aria-label="${prefs.open ? "收起每日账本" : "展开每日账本"}">
          <span class="dl-fab-mark ${checked ? "is-checked" : ""}">${checked ? icon("check") : icon("chart")}</span>
          <span><strong>${escapeHtml(fabCost)}</strong><small>${checked ? "今日已打卡" : "每日账本"}</small></span>
        </button>
        <section class="dl-panel" aria-label="每日账本漂浮窗">
          <div class="dl-overlay"></div>
          <div class="dl-content">
            <header class="dl-header" data-drag-handle>
              <span class="dl-grip" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
              <div class="dl-title"><span class="dl-logo">D</span><div><strong>Daily Ledger</strong><small>拖动这里移动 · 打卡与模型消费</small></div></div>
              <div class="dl-header-actions"><button class="dl-icon-button" data-action="refresh" type="button" aria-label="刷新">${icon("refresh")}</button><button class="dl-icon-button" data-action="toggle" type="button" aria-label="收起">${icon("close")}</button></div>
            </header>
            <nav class="dl-tabs" aria-label="账本页面">${tabButton("today", "今日", "check")}${tabButton("detail", "统计", "chart")}${tabButton("style", "背景", "palette")}</nav>
            <main class="dl-body">${panelBody()}</main>
          </div>
        </section>`
      applyPanelBackground()
      applyPosition()
      if (state.animateOpen) {
        state.animateOpen = false
        window.requestAnimationFrame(() => root && root.classList.remove("is-opening"))
      }
    }

    function applyPosition() {
      if (!root) return
      if (prefs.position && Number.isFinite(prefs.position.left) && Number.isFinite(prefs.position.top)) {
        var maxLeft = Math.max(8, window.innerWidth - root.offsetWidth - 8)
        var maxTop = Math.max(8, window.innerHeight - Math.min(root.offsetHeight, window.innerHeight - 16) - 8)
        var left = Math.max(8, Math.min(maxLeft, prefs.position.left))
        var top = Math.max(8, Math.min(maxTop, prefs.position.top))
        root.style.left = `${left}px`
        root.style.top = `${top}px`
        root.style.right = "auto"
        root.style.bottom = "auto"
        if (left !== prefs.position.left || top !== prefs.position.top) {
          prefs.position = { left, top }
          savePrefs()
        }
      } else {
        root.style.left = "auto"
        root.style.top = "auto"
        root.style.right = "24px"
        root.style.bottom = "24px"
      }
    }

    function onClick(event) {
      var target = event.target.closest("[data-action]")
      if (!target || !root.contains(target)) return
      var action = target.dataset.action
      if (action === "toggle") {
        if (Date.now() < state.suppressToggleUntil) return
        if (!prefs.open) state.animateOpen = true
        prefs.open = !prefs.open
        savePrefs()
        render()
      } else if (action === "tab") {
        prefs.tab = target.dataset.tab
        savePrefs()
        render()
      } else if (action === "refresh") {
        refresh()
      } else if (action === "check-in") {
        performCheckIn()
      } else if (action === "preset") {
        prefs.background = target.dataset.value
        prefs.backgroundKind = "preset"
        prefs.backgroundName = ""
        savePrefs()
        render()
      } else if (action === "url") {
        var input = root.querySelector("#dl-bg-url")
        var candidate = input ? input.value.trim() : ""
        try {
          var parsed = new URL(candidate)
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error()
          prefs.background = parsed.href
          prefs.backgroundKind = "image"
          prefs.backgroundName = parsed.hostname
          savePrefs()
          render()
        } catch {
          if (input) { input.setCustomValidity("请输入有效的 http(s) 图片网址"); input.reportValidity(); input.setCustomValidity("") }
        }
      } else if (action === "reset-style") {
        prefs.background = DEFAULT_BACKGROUND
        prefs.backgroundKind = "preset"
        prefs.backgroundName = ""
        prefs.opacity = 0.82
        savePrefs()
        render()
      }
    }

    function onChange(event) {
      var action = event.target && event.target.dataset ? event.target.dataset.action : ""
      if (action === "days") {
        prefs.days = Number(event.target.value)
        savePrefs()
        refresh()
      } else if (action === "currency") {
        prefs.currency = event.target.value
        savePrefs()
        refresh()
      } else if (action === "color") {
        prefs.background = event.target.value
        prefs.backgroundKind = "color"
        prefs.backgroundName = ""
        savePrefs()
        applyPanelBackground()
      } else if (action === "file") {
        var file = event.target.files && event.target.files[0]
        if (!file) return
        if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
          state.error = "请选择 PNG、JPG、WebP 或 GIF 图片"
          render()
          return
        }
        if (file.size > 2_000_000) {
          state.error = "背景图片不能超过 2 MB"
          render()
          return
        }
        var reader = new FileReader()
        reader.onload = () => {
          prefs.background = String(reader.result)
          prefs.backgroundKind = "local-image"
          prefs.backgroundName = file.name
          savePrefs()
          render()
        }
        reader.readAsDataURL(file)
      }
    }

    function onInput(event) {
      if (event.target && event.target.dataset && event.target.dataset.action === "opacity") {
        prefs.opacity = Number(event.target.value)
        savePrefs()
        var label = root.querySelector('label[for="dl-opacity"] b')
        if (label) label.textContent = `${Math.round(prefs.opacity * 100)}%`
        applyPanelBackground()
      }
    }

    async function performCheckIn() {
      var note = root.querySelector(".dl-note")
      state.saving = true
      render()
      try {
        await api("/daily-ledger/check-in", { note: note ? note.value : "" })
        await refresh()
      } catch (error) {
        state.error = error && error.message ? error.message : String(error)
        state.saving = false
        render()
      } finally {
        state.saving = false
      }
    }

    function onPointerDown(event) {
      var handle = event.target.closest("[data-drag-handle]")
      if (!handle) return
      if (handle.classList.contains("dl-header") && event.target.closest("button, input, select, textarea, label")) return
      var rect = root.getBoundingClientRect()
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        moved: false,
        handle
      }
      try { handle.setPointerCapture(event.pointerId) } catch {}
      root.classList.add("is-dragging")
      event.preventDefault()
    }

    function onPointerMove(event) {
      if (!drag || !root || event.pointerId !== drag.pointerId) return
      if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 4) drag.moved = true
      var width = root.offsetWidth
      var height = Math.min(root.offsetHeight, window.innerHeight - 16)
      var left = Math.max(8, Math.min(window.innerWidth - width - 8, event.clientX - drag.offsetX))
      var top = Math.max(8, Math.min(window.innerHeight - height - 8, event.clientY - drag.offsetY))
      root.style.left = `${left}px`
      root.style.top = `${top}px`
      root.style.right = "auto"
      root.style.bottom = "auto"
      prefs.position = { left, top }
    }

    function onPointerUp(event) {
      if (!drag || event.pointerId !== drag.pointerId) return
      try { drag.handle.releasePointerCapture(drag.pointerId) } catch {}
      if (drag.moved) state.suppressToggleUntil = Date.now() + 300
      drag = null
      root.classList.remove("is-dragging")
      savePrefs()
    }

    function css() {
      return `
      #dsh-daily-ledger{--dl-white:#f8fbff;--dl-muted:rgba(229,239,255,.68);--dl-line:rgba(255,255,255,.13);position:fixed;z-index:9998;font-family:Inter,"SF Pro Display","PingFang SC","Microsoft YaHei",sans-serif;color:var(--dl-white);font-size:13px;line-height:1.45;letter-spacing:.01em;filter:drop-shadow(0 20px 38px rgba(3,9,24,.28))}
      #dsh-daily-ledger *{box-sizing:border-box}
      #dsh-daily-ledger button,#dsh-daily-ledger input,#dsh-daily-ledger select,#dsh-daily-ledger textarea{font:inherit}
      #dsh-daily-ledger svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
      .dl-fab{display:flex;align-items:center;gap:10px;min-width:150px;height:58px;padding:7px 16px 7px 8px;border:1px solid rgba(255,255,255,.18);border-radius:19px;color:#fff;background:linear-gradient(135deg,#1a2d50,#263d68);box-shadow:0 12px 32px rgba(7,16,38,.35),inset 0 1px rgba(255,255,255,.12);cursor:grab;touch-action:none;transition:transform .2s ease,opacity .2s ease}
      .dl-fab:hover{transform:translateY(-2px)}.dl-fab-mark{display:grid;place-items:center;width:42px;height:42px;border-radius:14px;background:rgba(255,255,255,.1);color:#9db9ff}.dl-fab-mark.is-checked{background:#d7ff70;color:#1e3512}.dl-fab>span:last-child{display:flex;flex-direction:column;align-items:flex-start}.dl-fab strong{font-size:15px;line-height:18px}.dl-fab small{color:rgba(255,255,255,.62);font-size:11px}
      .dl-panel{--dl-overlay:.82;display:none;position:relative;isolation:isolate;width:min(390px,calc(100vw - 24px));max-height:calc(100vh - 32px);overflow:hidden;border:1px solid rgba(255,255,255,.18);border-radius:24px;background:linear-gradient(145deg,#13233f,#22385d);box-shadow:0 28px 64px rgba(4,10,28,.42),inset 0 1px rgba(255,255,255,.12);backdrop-filter:blur(22px) saturate(125%)}
      .dl-overlay{position:absolute;z-index:-1;inset:0;background:rgba(8,16,33,var(--dl-overlay));backdrop-filter:blur(9px)}.dl-content{position:relative;display:flex;flex-direction:column;max-height:calc(100vh - 32px)}
      #dsh-daily-ledger.is-open .dl-panel{display:block}#dsh-daily-ledger.is-open.is-opening .dl-panel{animation:dl-in .22s ease-out both}#dsh-daily-ledger.is-open .dl-fab{display:none}@keyframes dl-in{from{opacity:0;transform:translateY(9px) scale(.98)}to{opacity:1;transform:none}}
      .dl-header{display:flex;align-items:center;justify-content:space-between;padding:16px 17px 12px;cursor:grab;touch-action:none;user-select:none}.is-dragging .dl-header,.is-dragging .dl-fab{cursor:grabbing}.dl-grip{display:grid;grid-template-columns:repeat(2,3px);gap:3px;margin-right:9px;padding:5px}.dl-grip i{width:3px;height:3px;border-radius:50%;background:rgba(255,255,255,.4)}.dl-title{display:flex;min-width:0;flex:1;align-items:center;gap:10px}.dl-logo{display:grid;place-items:center;width:34px;height:34px;border-radius:12px;background:linear-gradient(145deg,#d7ff70,#8eefca);color:#143123;font-size:16px;font-weight:850;box-shadow:0 6px 18px rgba(176,255,139,.18)}.dl-title>div{display:flex;min-width:0;flex-direction:column}.dl-title strong{font-size:14px;line-height:17px}.dl-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;color:var(--dl-muted)}.dl-header-actions{display:flex;gap:5px}.dl-icon-button{display:grid;place-items:center;width:32px;height:32px;padding:0;border:1px solid transparent;border-radius:10px;background:rgba(255,255,255,.06);color:rgba(255,255,255,.72);cursor:pointer}.dl-icon-button:hover{background:rgba(255,255,255,.12);color:#fff}
      .dl-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin:0 16px;padding:4px;border:1px solid rgba(255,255,255,.08);border-radius:14px;background:rgba(4,10,24,.18)}.dl-tab{display:flex;align-items:center;justify-content:center;gap:6px;height:34px;border:0;border-radius:10px;color:var(--dl-muted);background:transparent;cursor:pointer}.dl-tab svg{width:15px;height:15px}.dl-tab.is-active{color:#fff;background:rgba(255,255,255,.13);box-shadow:inset 0 1px rgba(255,255,255,.08)}
      .dl-body{padding:16px;overflow:auto;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent}.dl-hero{display:flex;align-items:flex-start;justify-content:space-between;padding:3px 2px 14px}.dl-kicker{display:block;color:var(--dl-muted);font-size:11px}.dl-amount{margin:4px 0 3px;font-size:27px;font-weight:760;letter-spacing:-.045em}.dl-subtle{color:var(--dl-muted);font-size:11px}.dl-streak{display:flex;align-items:baseline;gap:2px;padding:9px 11px;border:1px solid rgba(215,255,112,.2);border-radius:15px;background:rgba(215,255,112,.09);color:#dcff85}.dl-streak svg{width:17px;height:17px;margin-right:3px}.dl-streak strong{font-size:21px;line-height:1}.dl-streak span{font-size:10px}
      .dl-metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-bottom:12px}.dl-metric{display:flex;flex-direction:column;gap:3px;padding:10px;border:1px solid var(--dl-line);border-radius:13px;background:rgba(255,255,255,.045)}.dl-metric span{font-size:9px;color:var(--dl-muted)}.dl-metric strong{font-size:14px}.dl-metric.is-accent strong{color:#bdefff}
      .dl-check-card{padding:13px;border:1px solid rgba(255,255,255,.11);border-radius:17px;background:rgba(255,255,255,.055)}.dl-check-card.is-checked{border-color:rgba(215,255,112,.23);background:linear-gradient(140deg,rgba(215,255,112,.09),rgba(255,255,255,.04))}.dl-check-head{display:flex;align-items:center;gap:10px}.dl-check-icon{display:grid;place-items:center;width:36px;height:36px;border-radius:12px;background:rgba(255,255,255,.09);color:#dcff85;font-size:14px;font-weight:700}.dl-check-head>div:last-child{display:flex;flex-direction:column}.dl-check-head strong{font-size:13px}.dl-check-head span{font-size:10px;color:var(--dl-muted)}.dl-note{width:100%;margin:11px 0 8px;padding:9px 10px;resize:none;border:1px solid var(--dl-line);border-radius:11px;outline:none;color:#fff;background:rgba(3,8,20,.22)}.dl-note::placeholder{color:rgba(255,255,255,.35)}.dl-note:focus{border-color:rgba(176,215,255,.52);box-shadow:0 0 0 3px rgba(139,183,255,.1)}.dl-primary,.dl-secondary{width:100%;height:36px;border:0;border-radius:11px;font-weight:650;cursor:pointer}.dl-primary{background:linear-gradient(135deg,#d7ff70,#95ecc9);color:#173021}.dl-primary:hover{filter:brightness(1.04)}.dl-primary:disabled{opacity:.55;cursor:wait}.dl-secondary{border:1px solid var(--dl-line);color:#fff;background:rgba(255,255,255,.06)}
      .dl-toolbar{display:flex;align-items:center;gap:7px;margin-bottom:16px}.dl-toolbar label{display:flex;align-items:center;gap:5px;color:var(--dl-muted);font-size:10px}.dl-toolbar select{height:30px;padding:0 25px 0 9px;border:1px solid var(--dl-line);border-radius:9px;color:#fff;background:#172641}.dl-toolbar .dl-icon-button{margin-left:auto}.dl-section-title{display:flex;align-items:baseline;justify-content:space-between;margin:12px 1px 8px}.dl-section-title strong{font-size:12px}.dl-section-title span{font-size:9px;color:var(--dl-muted)}
      .dl-chart{display:flex;align-items:flex-end;gap:7px;height:116px;padding:8px 8px 5px;border:1px solid rgba(255,255,255,.09);border-radius:15px;background:rgba(4,10,24,.16);overflow-x:auto}.dl-bar-wrap{display:flex;flex:1;min-width:32px;height:96px;flex-direction:column;justify-content:flex-end;align-items:center;gap:3px}.dl-bar{width:min(24px,75%);min-height:6px;border-radius:7px 7px 3px 3px;background:linear-gradient(180deg,#caff80,#67cbb6);box-shadow:0 0 16px rgba(151,239,186,.13)}.dl-bar-wrap span,.dl-bar-value{font-size:8px;color:var(--dl-muted)}.dl-bar-value{color:rgba(255,255,255,.82)}.dl-models{display:flex;flex-direction:column;gap:7px}.dl-model-card{padding:11px;border:1px solid rgba(255,255,255,.09);border-radius:14px;background:rgba(255,255,255,.045)}.dl-model-head{display:flex;justify-content:space-between;gap:8px}.dl-model-head>div{display:flex;min-width:0;flex-direction:column}.dl-model-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}.dl-model-head span{color:var(--dl-muted);font-size:9px}.dl-model-head b{flex:none;font-size:10px;color:#dcff85}.dl-model-tokens{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:8px;color:var(--dl-muted);font-size:9px}.dl-pricing-note{margin-top:11px;text-align:center;color:rgba(255,255,255,.42);font-size:8px}
      .dl-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:7px}.dl-presets button{position:relative;height:54px;overflow:hidden;border:1px solid rgba(255,255,255,.18);border-radius:12px;cursor:pointer}.dl-presets button span{position:absolute;right:0;bottom:0;left:0;padding:3px;color:#fff;background:rgba(0,0,0,.35);font-size:8px}.dl-setting-row,.dl-setting-block{margin-top:14px}.dl-setting-row label,.dl-setting-block>label{display:flex;align-items:center;justify-content:space-between;color:var(--dl-muted);font-size:10px}.dl-setting-block small{font-size:8px;color:rgba(255,255,255,.38)}.dl-color{width:44px;height:28px;padding:2px;border:1px solid var(--dl-line);border-radius:8px;background:transparent;cursor:pointer}.dl-inline{display:flex;gap:6px;margin-top:6px}.dl-input{min-width:0;flex:1;height:33px;padding:0 9px;border:1px solid var(--dl-line);border-radius:9px;outline:none;color:#fff;background:rgba(3,8,20,.24)}.dl-inline button{display:grid;place-items:center;height:33px;padding:0 12px;border:1px solid var(--dl-line);border-radius:9px;color:#fff;background:rgba(255,255,255,.07);cursor:pointer}.dl-upload-button{display:flex!important;align-items:center!important;justify-content:flex-start!important;gap:10px;margin-top:7px;padding:10px;border:1px dashed rgba(255,255,255,.23);border-radius:12px;background:rgba(255,255,255,.045);cursor:pointer}.dl-upload-button:hover{border-color:rgba(215,255,112,.5);background:rgba(215,255,112,.07)}.dl-upload-button input{display:none}.dl-upload-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:rgba(255,255,255,.09);color:#d7ff70;font-size:20px}.dl-upload-button>span:nth-child(2){display:flex;min-width:0;flex-direction:column}.dl-upload-button strong{color:#fff;font-size:11px}.dl-upload-button small{overflow:hidden;max-width:260px;text-overflow:ellipsis;white-space:nowrap}.dl-range{width:100%;margin-top:7px;accent-color:#bdf58a}.dl-help{margin:10px 3px 0;text-align:center;color:rgba(255,255,255,.43);font-size:9px}
      .dl-empty,.dl-loading,.dl-error{display:flex;min-height:120px;align-items:center;justify-content:center;flex-direction:column;gap:8px;color:var(--dl-muted);text-align:center}.dl-loading i{width:22px;height:22px;border:2px solid rgba(255,255,255,.18);border-top-color:#d7ff70;border-radius:50%;animation:dl-spin .7s linear infinite}@keyframes dl-spin{to{transform:rotate(360deg)}}.dl-error strong{color:#ffc1c1}.dl-error span{font-size:10px}.dl-error button{padding:6px 13px;border:1px solid var(--dl-line);border-radius:9px;color:#fff;background:rgba(255,255,255,.07);cursor:pointer}
      @media(max-width:560px){#dsh-daily-ledger{right:12px!important;bottom:12px!important;left:auto!important;top:auto!important}.dl-panel{width:calc(100vw - 24px);max-height:calc(100vh - 24px)}.dl-content{max-height:calc(100vh - 24px)}}
      @media(prefers-reduced-motion:reduce){#dsh-daily-ledger *{animation:none!important;transition:none!important}}
      `
    }

    function mount() {
      document.getElementById("dsh-daily-ledger")?.remove()
      document.querySelector('style[data-plugin-css="dsh-daily-ledger"]')?.remove()
      styleTag = document.createElement("style")
      styleTag.dataset.pluginCss = "dsh-daily-ledger"
      styleTag.textContent = css()
      document.head.appendChild(styleTag)
      root = document.createElement("div")
      root.id = "dsh-daily-ledger"
      document.body.appendChild(root)
      root.addEventListener("click", onClick)
      root.addEventListener("change", onChange)
      root.addEventListener("input", onInput)
      root.addEventListener("pointerdown", onPointerDown)
      document.addEventListener("pointermove", onPointerMove)
      document.addEventListener("pointerup", onPointerUp)
      window.addEventListener("resize", applyPosition)
      render()
      refresh()
      refreshTimer = window.setInterval(refresh, 30000)
    }

    function unmount() {
      if (refreshTimer) window.clearInterval(refreshTimer)
      refreshTimer = null
      document.removeEventListener("pointermove", onPointerMove)
      document.removeEventListener("pointerup", onPointerUp)
      window.removeEventListener("resize", applyPosition)
      if (root) root.remove()
      if (styleTag) styleTag.remove()
      root = null
      styleTag = null
    }

    function apply(ctx) {
      mount()
      if (typeof ctx.effect === "function") ctx.effect(() => unmount, "daily-ledger: floating window")
    }

    exports.apply = apply
    exports.inject = []
    return module.exports
  }
})
