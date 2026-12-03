(function () {
  "use strict";

  const BASE_PATH = window.location.pathname.startsWith("/test") ? "/test" : "";
  function appUrl(path) {
    return `${BASE_PATH}${path}`;
  }

  const state = {
    oauthConfigured: false,
    allowDemoMode: true,
    redirectUri: "",
    connected: false,
    demoMode: false,
    profile: null,
    scopes: [],
    alertSettings: {
      mode: "custom",
      messageTemplate: "*{name}* *{amount} {currency}* bağışladı!",
      specialTextColor: "#ffb300",
      durationMs: 6000,
      imageHref: "",
      soundHref: "",
      currency: "TRY",
      showUserMessage: true,
      alsoRecordDonation: false
    },
    recentLogs: [],
    testSendType: "alert"
  };

  function toast(msg, type) {
    if (typeof window.__playsellShowToast === "function") {
      window.__playsellShowToast(msg, type);
      return;
    }
    alert(msg);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatDateTR(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleString("tr-TR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    } catch {
      return iso || "—";
    }
  }

  function formatMoney(amount, currency) {
    const num = Number(amount || 0);
    const sym = currency === "USD" ? "$" : currency === "EUR" ? "€" : "₺";
    return `+${num.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${sym}`;
  }

  /* ---------------------------------------------------
     API Helpers
     --------------------------------------------------- */
  async function apiJson(url, options) {
    const res = await fetch(appUrl(url), {
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.message || `Sunucu hatası (${res.status})`);
    }
    return data;
  }

  async function fetchStatus() {
    try {
      const data = await apiJson("/api/streamlabs/status", { method: "GET" });
      state.oauthConfigured = Boolean(data.oauthConfigured);
      state.allowDemoMode = Boolean(data.allowDemoMode);
      state.redirectUri = data.redirectUri || "";
      state.connected = Boolean(data.connected);
      state.demoMode = Boolean(data.demoMode);
      state.profile = data.profile || null;
      state.scopes = Array.isArray(data.scopes) ? data.scopes : [];
      if (data.alertSettings) {
        state.alertSettings = { ...state.alertSettings, ...data.alertSettings };
      }
      state.recentLogs = Array.isArray(data.recentLogs) ? data.recentLogs : [];

      syncAllUI();
      populateAlertEditor();
      renderPreview();
      renderLogs();
    } catch (err) {
      console.warn("Streamlabs durumu alınamadı:", err.message);
    }
  }

  /* ---------------------------------------------------
     OAuth2 Popup & Demo Connect / Disconnect
     --------------------------------------------------- */
  let oauthPopup = null;

  function startOAuthConnect() {
    if (!state.oauthConfigured) {
      toast(
        "Gerçek OAuth2 için .env dosyasına STREAMLABS_CLIENT_ID ve STREAMLABS_CLIENT_SECRET girin veya Demo OAuth2 ile test edin.",
        "error"
      );
      return;
    }

    const w = 520;
    const h = 680;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));

    oauthPopup = window.open(
      appUrl("/auth/streamlabs"),
      "playsell_streamlabs_oauth",
      `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`
    );

    if (!oauthPopup) {
      // Popup engellendiyse aynı sekmede yönlendir
      window.location.href = appUrl("/auth/streamlabs");
    }
  }

  async function connectDemoMode() {
    try {
      const nickInput = document.getElementById("spNick") || document.getElementById("saNick");
      const nick = (nickInput && nickInput.value.trim()) || "BunnyMontana";
      const data = await apiJson("/api/streamlabs/demo-connect", {
        method: "POST",
        body: JSON.stringify({ nick })
      });
      toast(data.message || "Demo Streamlabs bağlantısı aktif!", "success");
      await fetchStatus();
      await loadDonationsFromApi(false);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function disconnectStreamlabs() {
    try {
      const data = await apiJson("/api/streamlabs/disconnect", { method: "POST" });
      toast(data.message || "Streamlabs bağlantısı kaldırıldı.");
      await fetchStatus();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  window.addEventListener("message", function (ev) {
    if (ev.origin !== window.location.origin) return;
    if (!ev.data || ev.data.type !== "STREAMLABS_OAUTH_RESULT") return;

    if (ev.data.ok) {
      toast(ev.data.message || "Streamlabs hesabınız OAuth2 ile bağlandı!", "success");
      fetchStatus().then(() => loadDonationsFromApi(false));
    } else {
      toast(ev.data.message || "Streamlabs yetkilendirme tamamlanamadı.", "error");
    }
  });

  /* ---------------------------------------------------
     Sync Streamlabs Cards Across Application + Panel + Studio
     --------------------------------------------------- */
  function renderCardState({
    cardId,
    statusId,
    subId,
    btnId,
    inputId,
    scopesId,
    setupBannerId,
    demoBtnId,
    shortcutBtnId
  }) {
    const card = document.getElementById(cardId);
    const statusEl = document.getElementById(statusId);
    const subEl = document.getElementById(subId);
    const btn = document.getElementById(btnId);
    const hiddenInput = document.getElementById(inputId);
    const scopesEl = document.getElementById(scopesId);
    const setupBanner = document.getElementById(setupBannerId);
    const demoBtn = document.getElementById(demoBtnId);
    const shortcutBtn = document.getElementById(shortcutBtnId);

    if (hiddenInput) hiddenInput.value = state.connected ? "1" : "0";
    if (card) card.classList.toggle("is-connected", state.connected);

    if (statusEl) {
      statusEl.classList.toggle("is-connected", state.connected);
      if (state.connected) {
        statusEl.textContent = state.demoMode ? "Bağlandı (Demo)" : "Bağlandı";
      } else {
        statusEl.textContent = "Bağlı Değil";
      }
    }

    if (subEl) {
      if (state.connected && state.profile) {
        const namePart =
          state.profile.displayName && state.profile.displayName !== "Streamlabs Hesabı"
            ? `<strong style="color:#fff;">${escapeHtml(state.profile.displayName)}</strong> — `
            : "";
        subEl.innerHTML = `${namePart}Streamlabs hesabınız bağlı. Bağış bildirimleri aktif.`;
      } else {
        subEl.textContent = "Canlı yayın bağış bildirimleri (Alert Box) için Streamlabs hesabınızı bağlayın.";
      }
    }

    if (scopesEl) {
      scopesEl.hidden = true;
      scopesEl.innerHTML = "";
    }

    if (btn) {
      btn.disabled = false;
      btn.classList.toggle("is-disconnect", state.connected);
      if (state.connected) {
        btn.innerHTML = '<i class="fa-solid fa-link-slash"></i><span>Bağlantıyı Kes</span>';
      } else {
        btn.innerHTML = '<i class="fa-solid fa-plug"></i><span>StreamLabs Bağla</span>';
      }
    }

    if (demoBtn) {
      demoBtn.hidden = state.connected || state.oauthConfigured || !state.allowDemoMode;
    }
    if (shortcutBtn) {
      shortcutBtn.hidden = !state.connected;
    }

    if (setupBanner) {
      const showSetup = !state.oauthConfigured && (!state.connected || state.demoMode);
      setupBanner.hidden = !showSetup;
      const uriEl = setupBanner.querySelector("[data-redirect-uri]");
      if (uriEl && state.redirectUri) {
        uriEl.textContent = state.redirectUri;
      }
    }
  }

  function syncAllUI() {
    window.__playsellStreamlabsConnected = state.connected;

    renderCardState({
      cardId: "saStreamlabsCard",
      statusId: "saStreamlabsStatus",
      subId: "saStreamlabsSub",
      btnId: "btnConnectStreamlabs",
      inputId: "saStreamlabsConnectedInput",
      scopesId: "saStreamlabsScopes",
      setupBannerId: "saSlSetupBanner",
      demoBtnId: "btnSaDemoStreamlabs"
    });

    renderCardState({
      cardId: "spStreamlabsCard",
      statusId: "spStreamlabsStatus",
      subId: "spStreamlabsSub",
      btnId: "btnPanelStreamlabs",
      inputId: "spStreamlabsConnectedInput",
      scopesId: "spStreamlabsScopes",
      setupBannerId: "spSlSetupBanner",
      demoBtnId: "btnSpDemoStreamlabs",
      shortcutBtnId: "btnSpOpenAlertStudio"
    });

    renderCardState({
      cardId: "studioStreamlabsCard",
      statusId: "studioStreamlabsStatus",
      subId: "studioStreamlabsSub",
      btnId: "btnStudioStreamlabs",
      scopesId: "studioStreamlabsScopes",
      setupBannerId: "studioSlSetupBanner",
      demoBtnId: "btnStudioDemoStreamlabs"
    });

    const sendTestBtn = document.getElementById("btnSendTestDonation");
    if (sendTestBtn) {
      sendTestBtn.disabled = !state.connected;
      sendTestBtn.title = state.connected ? "" : "Önce Streamlabs hesabınızı bağlayın";
    }
  }

  /* ---------------------------------------------------
     Alert Editor & Live OBS Preview
     --------------------------------------------------- */
  function readEditorSettings() {
    const modeActive = document.querySelector("[data-sl-mode].is-active");
    return {
      mode: modeActive ? modeActive.getAttribute("data-sl-mode") : "custom",
      messageTemplate: (document.getElementById("slMsgTemplate")?.value || "").trim(),
      specialTextColor: document.getElementById("slColorHex")?.value || "#ffb300",
      durationMs: Number(document.getElementById("slDurationRange")?.value || 6000),
      imageHref: (document.getElementById("slImageUrl")?.value || "").trim(),
      soundHref: (document.getElementById("slSoundUrl")?.value || "").trim(),
      currency: document.getElementById("slCurrency")?.value || "TRY",
      showUserMessage: Boolean(document.getElementById("slShowUserMsg")?.checked)
    };
  }

  function populateAlertEditor() {
    const s = state.alertSettings;
    document.querySelectorAll("[data-sl-mode]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-sl-mode") === s.mode);
    });

    const msgEl = document.getElementById("slMsgTemplate");
    const colorPicker = document.getElementById("slColorPicker");
    const colorHex = document.getElementById("slColorHex");
    const range = document.getElementById("slDurationRange");
    const rangeVal = document.getElementById("slDurationVal");
    const imgEl = document.getElementById("slImageUrl");
    const soundEl = document.getElementById("slSoundUrl");
    const curEl = document.getElementById("slCurrency");
    const showMsgEl = document.getElementById("slShowUserMsg");

    if (msgEl) msgEl.value = s.messageTemplate;
    if (colorPicker) colorPicker.value = s.specialTextColor;
    if (colorHex) colorHex.value = s.specialTextColor;
    if (range) range.value = String(s.durationMs);
    if (rangeVal) rangeVal.textContent = `${(s.durationMs / 1000).toFixed(1)} sn`;
    if (imgEl) imgEl.value = s.imageHref || "";
    if (soundEl) soundEl.value = s.soundHref || "";
    if (curEl) curEl.value = s.currency || "TRY";
    if (showMsgEl) showMsgEl.checked = s.showUserMessage !== false;

    const customWrap = document.getElementById("slCustomFieldsWrap");
    if (customWrap) {
      customWrap.style.opacity = s.mode === "custom" ? "1" : "0.55";
    }
  }

  function renderHighlightedHeadline(template, color, donorName, amount, currency) {
    const filled = (template || "*{name}* *{amount} {currency}* bağışladı!")
      .replace(/\{name\}/gi, donorName || "PlaysellTest")
      .replace(/\{amount\}/gi, String(amount || 50))
      .replace(/\{currency\}/gi, currency || "TRY");

    const escaped = escapeHtml(filled);
    return escaped.replace(/\*([^*]+)\*/g, (_, inner) => {
      return `<span style="color:${escapeHtml(color)};">${inner}</span>`;
    });
  }

  function renderPreview(animate) {
    const s = readEditorSettings();
    const donorName = document.getElementById("slTestDonor")?.value.trim() || "PlaysellTest";
    const amount = document.getElementById("slTestAmount")?.value.trim() || "50";
    const userMsg = document.getElementById("slTestMessage")?.value.trim() || "Harika yayın, devam!";

    const headlineEl = document.getElementById("slPreviewHeadline");
    const msgEl = document.getElementById("slPreviewUserMsg");
    const mediaEl = document.getElementById("slPreviewMedia");
    const boxEl = document.getElementById("slPreviewBox");
    const timerFill = document.getElementById("slPreviewTimerFill");
    const durBadge = document.getElementById("slPreviewDurBadge");

    if (headlineEl) {
      headlineEl.innerHTML = renderHighlightedHeadline(
        s.messageTemplate,
        s.specialTextColor,
        donorName,
        amount,
        s.currency
      );
    }
    if (msgEl) {
      msgEl.hidden = !s.showUserMessage;
      msgEl.textContent = userMsg;
    }
    if (durBadge) {
      durBadge.textContent = `${(s.durationMs / 1000).toFixed(1)} sn`;
    }
    if (mediaEl) {
      if (s.imageHref) {
        mediaEl.innerHTML = `<img src="${escapeHtml(s.imageHref)}" alt="Alert Görseli" onerror="this.parentElement.innerHTML='<i class=\\'fa-solid fa-bolt\\'></i>'">`;
      } else {
        mediaEl.innerHTML = '<i class="fa-solid fa-bolt"></i>';
      }
    }
    if (boxEl) {
      boxEl.style.borderColor = `${s.specialTextColor}66`;
      if (animate) {
        boxEl.classList.remove("is-animating");
        void boxEl.offsetWidth;
        boxEl.classList.add("is-animating");
      }
    }
    if (timerFill && animate) {
      timerFill.style.transition = "none";
      timerFill.style.transform = "scaleX(1)";
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          timerFill.style.transition = `transform ${s.durationMs}ms linear`;
          timerFill.style.transform = "scaleX(0)";
        });
      });
    }
  }

  function playTestSound(soundUrl) {
    if (soundUrl && soundUrl.trim()) {
      const audio = new Audio(soundUrl.trim());
      audio.volume = 0.6;
      audio.play().catch(() => {
        toast("Ses dosyası oynatılamadı (URL erişimini veya CORS ayarını kontrol edin).", "error");
      });
      return;
    }
    // Varsayılan kısa bildirim sesi (Web Audio API)
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [587.33, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + i * 0.11);
        gain.gain.setValueAtTime(0.14, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.11);
        osc.stop(now + i * 0.11 + 0.26);
      });
    } catch {
      // ignore audio context errors
    }
  }

  async function saveAlertSettings() {
    const btn = document.getElementById("btnSaveAlertSettings");
    const payload = readEditorSettings();
    try {
      if (btn) btn.disabled = true;
      const data = await apiJson("/api/streamlabs/alert-settings", {
        method: "PUT",
        body: JSON.stringify(payload)
      });
      state.alertSettings = data.alertSettings;
      toast(data.message || "Alert ayarları kaydedildi!", "success");
      renderPreview(true);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------------------------------------------
     Deneme Bağışı Gönderme
     --------------------------------------------------- */
  async function sendTestDonation() {
    if (!state.connected) {
      toast("Deneme bağışı göndermek için önce Streamlabs hesabınızı bağlayın.", "error");
      return;
    }

    const btn = document.getElementById("btnSendTestDonation");
    const donorName = document.getElementById("slTestDonor")?.value.trim() || "PlaysellTest";
    const amount = Number(document.getElementById("slTestAmount")?.value || 50);
    const message = document.getElementById("slTestMessage")?.value.trim() || "";
    const overrideSettings = readEditorSettings();

    try {
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Gönderiliyor...</span>';
      }

      const data = await apiJson("/api/streamlabs/test-donation", {
        method: "POST",
        body: JSON.stringify({
          donorName,
          amount,
          currency: overrideSettings.currency,
          message,
          sendType: state.testSendType,
          overrideSettings
        })
      });

      renderPreview(true);
      playTestSound(overrideSettings.soundHref);
      toast(data.message || "Deneme bağışı gönderildi!", "success");
      await fetchStatus();
      if (state.testSendType === "donation" || state.testSendType === "both") {
        await loadDonationsFromApi(false);
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      if (btn) {
        btn.disabled = !state.connected;
        btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i><span>Deneme Bağışı Gönder</span>';
      }
    }
  }

  function renderLogs() {
    const listEl = document.getElementById("slTestLogsList");
    if (!listEl) return;
    if (!state.recentLogs.length) {
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:#7d8997;font-size:.74rem;border:1px dashed #2b3244;border-radius:10px;">Henüz deneme bağışı gönderilmedi. Yukarıdan ilk testinizi tetikleyebilirsiniz.</div>`;
      return;
    }

    listEl.innerHTML = state.recentLogs
      .map((log) => {
        const typeLabel =
          log.sendType === "donation"
            ? "Deneme Bağışı"
            : log.sendType === "both"
            ? "Kayıt + Özel Alert"
            : "Test Alerti";
        return `
          <div class="sl-log-item">
            <div class="sl-log-left">
              <strong>${escapeHtml(log.donorName)} — ${escapeHtml(log.amount)} ${escapeHtml(log.currency)}</strong>
              <small>${escapeHtml(log.message || "Mesaj yok")} • ${escapeHtml(formatDateTR(log.at))}</small>
            </div>
            <div class="sl-log-right">
              <span class="sl-endpoint-tag">${escapeHtml(typeLabel)}</span>
              ${log.demoMode ? '<span class="sl-demo-pill">Demo</span>' : '<span class="sp-badge-done">Gönderildi</span>'}
            </div>
          </div>
        `;
      })
      .join("");
  }

  /* ---------------------------------------------------
     Bağışlar Sekmesi Streamlabs Senkronizasyonu
     --------------------------------------------------- */
  async function loadDonationsFromApi(notify) {
    const tbody = document.getElementById("spDonationsBody");
    if (!tbody) return;
    try {
      const data = await apiJson("/api/streamlabs/donations", { method: "GET" });
      const items = Array.isArray(data.donations) ? data.donations : [];
      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#828e9b;padding:24px;">Henüz Streamlabs bağış kaydı bulunamadı.</td></tr>`;
      } else {
        tbody.innerHTML = items
          .map(
            (d) => `
            <tr>
              <td data-label="Bağış No" style="color:#d6b85d;font-weight:700;">#${escapeHtml(d.donation_id)}</td>
              <td data-label="Gönderen"><span class="sp-donor-name">${escapeHtml(d.name)}</span></td>
              <td data-label="Bağış Mesajı"><span class="sp-donor-msg">${escapeHtml(d.message || "—")}</span></td>
              <td data-label="Tutar"><span class="sp-amount-pos">${escapeHtml(formatMoney(d.amount, d.currency))}</span></td>
              <td data-label="Tarih" style="color:#8c97a4;white-space:nowrap;">${escapeHtml(formatDateTR(d.created_at))}</td>
              <td data-label="Durum"><span class="sp-badge-done">${d.source === "test" ? "Test Bağışı" : "Tamamlandı"}</span></td>
            </tr>
          `
          )
          .join("");
      }

      const total = items.reduce((acc, i) => acc + Number(i.amount || 0), 0);
      const statTotal = document.getElementById("spStatTotalDonation");
      const statCount = document.getElementById("spStatCountDonation");
      if (statTotal) statTotal.textContent = `${total.toLocaleString("tr-TR", { minimumFractionDigits: 2 })} ₺`;
      if (statCount) statCount.textContent = `${items.length} Bağış`;

      if (notify) {
        toast(
          data.source === "streamlabs"
            ? "Bağışlar Streamlabs API'den güncellendi!"
            : "Bağış listesi yenilendi.",
          "success"
        );
      }
    } catch (err) {
      if (notify) toast(err.message, "error");
    }
  }

  /* ---------------------------------------------------
     Event Bindings
     --------------------------------------------------- */
  function bindEvents() {
    ["btnConnectStreamlabs", "btnPanelStreamlabs", "btnStudioStreamlabs"].forEach((id) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener("click", function () {
        if (state.connected) {
          disconnectStreamlabs();
        } else {
          startOAuthConnect();
        }
      });
    });

    ["btnSaDemoStreamlabs", "btnSpDemoStreamlabs", "btnStudioDemoStreamlabs"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.addEventListener("click", connectDemoMode);
    });

    const shortcutBtn = document.getElementById("btnSpOpenAlertStudio");
    if (shortcutBtn) {
      shortcutBtn.addEventListener("click", function () {
        const alertTab = document.querySelector('[data-sp-tab="alerts"]');
        if (alertTab) alertTab.click();
      });
    }

    // Mode toggle
    document.querySelectorAll("[data-sl-mode]").forEach((btn) => {
      btn.addEventListener("click", function () {
        document.querySelectorAll("[data-sl-mode]").forEach((b) => b.classList.toggle("is-active", b === this));
        const customWrap = document.getElementById("slCustomFieldsWrap");
        if (customWrap) {
          customWrap.style.opacity = this.getAttribute("data-sl-mode") === "custom" ? "1" : "0.55";
        }
        renderPreview(false);
      });
    });

    // Template variable chips
    document.querySelectorAll("[data-sl-insert-token]").forEach((chip) => {
      chip.addEventListener("click", function () {
        const input = document.getElementById("slMsgTemplate");
        if (!input) return;
        const token = this.getAttribute("data-sl-insert-token");
        const start = input.selectionStart || input.value.length;
        const end = input.selectionEnd || input.value.length;
        input.value = input.value.slice(0, start) + token + input.value.slice(end);
        input.focus();
        renderPreview(false);
      });
    });

    // Color picker <-> Hex sync
    const colorPicker = document.getElementById("slColorPicker");
    const colorHex = document.getElementById("slColorHex");
    if (colorPicker && colorHex) {
      colorPicker.addEventListener("input", function () {
        colorHex.value = this.value;
        renderPreview(false);
      });
      colorHex.addEventListener("input", function () {
        if (/^#[0-9a-fA-F]{6}$/.test(this.value)) {
          colorPicker.value = this.value;
        }
        renderPreview(false);
      });
    }

    // Duration slider
    const range = document.getElementById("slDurationRange");
    const rangeVal = document.getElementById("slDurationVal");
    if (range && rangeVal) {
      range.addEventListener("input", function () {
        rangeVal.textContent = `${(Number(this.value) / 1000).toFixed(1)} sn`;
        renderPreview(false);
      });
    }

    // Image preset chips
    document.querySelectorAll("[data-sl-img-preset]").forEach((chip) => {
      chip.addEventListener("click", function () {
        const imgInput = document.getElementById("slImageUrl");
        if (imgInput) {
          imgInput.value = this.getAttribute("data-sl-img-preset");
          renderPreview(true);
        }
      });
    });

    // Live preview reactive inputs
    ["slMsgTemplate", "slImageUrl", "slCurrency", "slShowUserMsg", "slTestDonor", "slTestAmount", "slTestMessage"].forEach(
      (id) => {
        const el = document.getElementById(id);
        if (el) {
          el.addEventListener("input", () => renderPreview(false));
          el.addEventListener("change", () => renderPreview(false));
        }
      }
    );

    // Sound test & replay preview
    const soundTestBtn = document.getElementById("btnTestAlertSound");
    if (soundTestBtn) {
      soundTestBtn.addEventListener("click", () => {
        playTestSound(document.getElementById("slSoundUrl")?.value || "");
      });
    }

    const replayBtn = document.getElementById("btnReplayAlertPreview");
    if (replayBtn) {
      replayBtn.addEventListener("click", () => {
        renderPreview(true);
        playTestSound(document.getElementById("slSoundUrl")?.value || "");
      });
    }

    // Save alert settings
    const saveBtn = document.getElementById("btnSaveAlertSettings");
    if (saveBtn) saveBtn.addEventListener("click", saveAlertSettings);

    // Quick test amounts
    document.querySelectorAll("[data-sl-test-amount]").forEach((chip) => {
      chip.addEventListener("click", function () {
        const amountEl = document.getElementById("slTestAmount");
        if (amountEl) {
          amountEl.value = this.getAttribute("data-sl-test-amount");
          document.querySelectorAll("[data-sl-test-amount]").forEach((c) => c.classList.toggle("is-active", c === this));
          renderPreview(false);
        }
      });
    });

    // Send type selector
    document.querySelectorAll("[data-sl-sendtype]").forEach((btn) => {
      btn.addEventListener("click", function () {
        state.testSendType = this.getAttribute("data-sl-sendtype");
        document.querySelectorAll("[data-sl-sendtype]").forEach((b) => b.classList.toggle("is-active", b === this));
      });
    });

    // Send test donation button
    const sendBtn = document.getElementById("btnSendTestDonation");
    if (sendBtn) sendBtn.addEventListener("click", sendTestDonation);

    // Refresh donations button
    const syncDonBtn = document.getElementById("btnSyncStreamlabsDonations");
    if (syncDonBtn) {
      syncDonBtn.addEventListener("click", () => loadDonationsFromApi(true));
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    bindEvents();
    fetchStatus();

    // URL hash #streamer-panel ile dönüldüyse doğrudan Yayıncı Paneline geç
    if (window.location.hash === "#streamer-panel") {
      const panelLink = document.querySelector('[data-switch-view="streamer-panel"]');
      if (panelLink) panelLink.click();
    }
  });
})();
