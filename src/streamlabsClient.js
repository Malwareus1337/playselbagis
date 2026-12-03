const STREAMLABS_API_BASE = "https://streamlabs.com/api/v2.0";

function getConfig() {
  const clientId = (process.env.STREAMLABS_CLIENT_ID || "").trim();
  const clientSecret = (process.env.STREAMLABS_CLIENT_SECRET || "").trim();
  const appBase = (process.env.APP_BASE_URL || "http://localhost:3456").replace(/\/+$/, "");
  const redirectUri = (process.env.STREAMLABS_REDIRECT_URI || `${appBase}/auth/streamlabs/callback`).trim();
  const extraUris = (
    process.env.STREAMLABS_EXTRA_REDIRECT_URIS ||
    "https://pinpirikli.com/test/auth/streamlabs/callback,http://localhost:3456/auth/streamlabs/callback"
  )
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  const redirectUris = Array.from(new Set([redirectUri, ...extraUris]));
  const scopesRaw = (
    process.env.STREAMLABS_SCOPES ||
    "donations.read donations.create alerts.create socket.token"
  ).trim();
  const scopes = scopesRaw.split(/\s+/).filter(Boolean);
  const allowDemoMode = String(process.env.ALLOW_DEMO_MODE || "true").toLowerCase() !== "false";

  return {
    clientId,
    clientSecret,
    redirectUri,
    redirectUris,
    scopes,
    scopesString: scopes.join(" "),
    configured: Boolean(clientId && clientSecret),
    allowDemoMode
  };
}

function buildAuthorizeUrl(state, redirectUriOverride) {
  const cfg = getConfig();
  if (!cfg.configured) {
    throw new Error("STREAMLABS_CLIENT_ID ve STREAMLABS_CLIENT_SECRET tanımlı değil.");
  }
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUriOverride || cfg.redirectUri,
    response_type: "code",
    scope: cfg.scopesString,
    state
  });
  return `${STREAMLABS_API_BASE}/authorize?${params.toString()}`;
}

async function parseStreamlabsResponse(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    let errMsg =
      (typeof data === "string" && data.trim()) ||
      (data && (data.error_description || data.message || data.error || data.raw)) ||
      `Streamlabs API HTTP ${res.status}`;
    if (String(errMsg).toLowerCase().includes("not whitelisted")) {
      errMsg =
        "Giriş yaptığınız Streamlabs hesabı, uygulamanızın Beyaz Listesinde (Whitelisted Users) bulunmuyor. Streamlabs uygulama ayarlarından bu hesabı Beyaz Liste'ye ekleyin veya beyaz listedeki hesapla oturum açın.";
    }
    const err = new Error(errMsg);
    err.status = res.status;
    err.details = data;
    throw err;
  }
  return data;
}

async function exchangeCodeForToken(code, redirectUriOverride) {
  const cfg = getConfig();
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUriOverride || cfg.redirectUri,
    code: String(code)
  });

  const res = await fetch(`${STREAMLABS_API_BASE}/token`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: body.toString()
  });

  return parseStreamlabsResponse(res);
}

async function refreshAccessToken(refreshToken) {
  const cfg = getConfig();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
    refresh_token: String(refreshToken)
  });

  const res = await fetch(`${STREAMLABS_API_BASE}/token`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: body.toString()
  });

  return parseStreamlabsResponse(res);
}

async function apiGet(endpoint, accessToken, query = null) {
  const url = new URL(`${STREAMLABS_API_BASE}${endpoint}`);
  if (query) {
    Object.entries(query).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") {
        url.searchParams.set(k, String(v));
      }
    });
  }

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Authorization: `Bearer ${accessToken}`
    }
  });

  return parseStreamlabsResponse(res);
}

async function apiPost(endpoint, accessToken, payload) {
  const res = await fetch(`${STREAMLABS_API_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(payload)
  });

  return parseStreamlabsResponse(res);
}

function normalizeUserProfile(raw) {
  const linkedPlatforms = [];
  let displayName = null;
  let avatar = null;
  let primaryPlatform = "Streamlabs";

  if (raw && raw.twitch && (raw.twitch.display_name || raw.twitch.name)) {
    linkedPlatforms.push({ platform: "Twitch", name: raw.twitch.display_name || raw.twitch.name });
    displayName = displayName || raw.twitch.display_name || raw.twitch.name;
    avatar = avatar || raw.twitch.icon_url || null;
    primaryPlatform = "Twitch";
  }
  if (raw && raw.youtube && raw.youtube.title) {
    linkedPlatforms.push({ platform: "YouTube", name: raw.youtube.title });
    displayName = displayName || raw.youtube.title;
    primaryPlatform = primaryPlatform === "Streamlabs" ? "YouTube" : primaryPlatform;
  }
  if (raw && raw.kick && (raw.kick.username || raw.kick.name)) {
    linkedPlatforms.push({ platform: "Kick", name: raw.kick.username || raw.kick.name });
    displayName = displayName || raw.kick.username || raw.kick.name;
    primaryPlatform = primaryPlatform === "Streamlabs" ? "Kick" : primaryPlatform;
  }
  if (raw && raw.facebook && raw.facebook.name) {
    linkedPlatforms.push({ platform: "Facebook", name: raw.facebook.name });
    displayName = displayName || raw.facebook.name;
    primaryPlatform = primaryPlatform === "Streamlabs" ? "Facebook" : primaryPlatform;
  }

  const sl = (raw && raw.streamlabs) || {};
  return {
    accountId: sl.id || (raw && raw.id) || null,
    displayName: sl.display_name || sl.username || displayName || "Streamlabs Hesabı",
    platform: primaryPlatform,
    linkedPlatforms,
    avatar: sl.thumbnail || avatar || null
  };
}

async function getUserProfile(accessToken) {
  const raw = await apiGet("/user", accessToken);
  return { raw, profile: normalizeUserProfile(raw) };
}

async function getDonations(accessToken, options = {}) {
  return apiGet("/donations", accessToken, {
    limit: options.limit || 25,
    currency: options.currency || undefined
  });
}

async function getSocketToken(accessToken) {
  return apiGet("/socket/token", accessToken);
}

async function createDonation(accessToken, { name, message, identifier, amount, currency, skipAlert }) {
  const payload = {
    name: String(name).slice(0, 25),
    identifier: String(identifier || `playsell_${Date.now()}`).slice(0, 64),
    amount: Number(amount),
    currency: String(currency || "TRY").toUpperCase()
  };
  if (message) {
    payload.message = String(message).slice(0, 255);
  }
  if (skipAlert) {
    payload.skip_alert = "yes";
  }
  return apiPost("/donations", accessToken, payload);
}

async function triggerCustomAlert(accessToken, options) {
  const payload = {
    type: options.type || "donation",
    message: String(options.message || "*PlaysellTest* *50 TRY* bağışladı!").slice(0, 255),
    duration: Math.min(20000, Math.max(1500, Number(options.durationMs) || 6000)),
    special_text_color: options.specialTextColor || "#ffb300"
  };

  if (options.userMessage) {
    payload.user_message = String(options.userMessage).slice(0, 255);
  }
  if (options.imageHref && options.imageHref.trim()) {
    payload.image_href = options.imageHref.trim();
  }
  if (options.soundHref && options.soundHref.trim()) {
    payload.sound_href = options.soundHref.trim();
  }

  return apiPost("/alerts", accessToken, payload);
}

function renderAlertMessage(template, { donorName, amount, currency }) {
  const tpl = (template && String(template).trim()) || "*{name}* *{amount} {currency}* bağışladı!";
  return tpl
    .replace(/\{name\}/gi, donorName)
    .replace(/\{amount\}/gi, String(amount))
    .replace(/\{currency\}/gi, String(currency).toUpperCase());
}

module.exports = {
  STREAMLABS_API_BASE,
  getConfig,
  buildAuthorizeUrl,
  exchangeCodeForToken,
  refreshAccessToken,
  getUserProfile,
  getDonations,
  getSocketToken,
  createDonation,
  triggerCustomAlert,
  renderAlertMessage
};
