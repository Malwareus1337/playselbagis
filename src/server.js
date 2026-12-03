require("dotenv").config();

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const session = require("express-session");

const store = require("./store");
const slClient = require("./streamlabsClient");

const app = express();
const router = express.Router();
const PORT = Number(process.env.PORT || 3456);
const DEFAULT_STREAMER_ID = "serto-bunnymontana";

app.set("trust proxy", 1);
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    name: "playsell.sid",
    secret: process.env.SESSION_SECRET || "playsell-dev-session-secret",
    proxy: true,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: "auto"
    }
  })
);

function resolveRedirectUri(req) {
  const cfg = slClient.getConfig();
  const host = (req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
  const proto = (req.get("x-forwarded-proto") || req.protocol || "http").split(",")[0].trim().toLowerCase();
  const basePath = req.baseUrl || "";
  const inferred = `${proto}://${host}${basePath}/auth/streamlabs/callback`;

  // 1) İstekten oluşan tam URL izinli listedeyse onu kullan
  const exact = cfg.redirectUris.find((u) => u.toLowerCase() === inferred);
  if (exact) return exact;

  // 2) Host eşleşen izinli URI varsa (örn. proxy /test önekini kırpmışsa) onu kullan
  const byHost = cfg.redirectUris.find((u) => {
    try {
      return new URL(u).host.toLowerCase() === host;
    } catch {
      return false;
    }
  });
  if (byHost) return byHost;

  return cfg.redirectUri;
}

function getStreamerId(req) {
  return (req.session && req.session.streamerId) || DEFAULT_STREAMER_ID;
}

function isValidOptionalHttpUrl(val) {
  if (!val || !String(val).trim()) return true;
  try {
    const u = new URL(String(val).trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

async function ensureFreshAccessToken(streamerId) {
  const rec = store.getStreamer(streamerId);
  if (!rec.streamlabs.connected) {
    throw Object.assign(new Error("Streamlabs hesabı bağlı değil."), { status: 400 });
  }
  if (rec.streamlabs.demoMode) {
    return { demoMode: true, accessToken: null };
  }

  let { accessToken, refreshToken, tokenExpiresAt } = store.getDecryptedTokens(streamerId);
  if (!accessToken) {
    throw Object.assign(new Error("Streamlabs erişim jetonu bulunamadı. Lütfen yeniden bağlanın."), {
      status: 401
    });
  }

  if (tokenExpiresAt && Date.now() >= tokenExpiresAt && refreshToken) {
    const refreshed = await slClient.refreshAccessToken(refreshToken);
    accessToken = refreshed.access_token;
    store.updateStreamlabsTokens(streamerId, {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token || refreshToken,
      expiresIn: refreshed.expires_in
    });
  }

  return { demoMode: false, accessToken };
}

function renderOAuthCallbackPage({ ok, message, profile, basePath = "" }) {
  const safeBase = basePath ? `${basePath}/` : "/";
  const safePayload = JSON.stringify({
    type: "STREAMLABS_OAUTH_RESULT",
    ok,
    message,
    profile: profile || null
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8">
  <title>Streamlabs Bağlantısı | Playsell</title>
  <style>
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #11151d; color: #f2f2f2; font-family: system-ui, -apple-system, sans-serif;
    }
    .card {
      max-width: 420px; width: calc(100% - 32px); padding: 26px; border-radius: 14px;
      border: 1px solid ${ok ? "#215441" : "#6b322b"};
      background: #161b26; text-align: center; box-shadow: 0 18px 40px rgba(0,0,0,.5);
    }
    .badge {
      display: inline-block; padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 700;
      background: ${ok ? "#14271f" : "rgba(255,101,82,.14)"};
      color: ${ok ? "#49d4a3" : "#ff806e"}; margin-bottom: 12px;
    }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0 0 18px; font-size: 13px; color: #9aa5b1; line-height: 1.5; }
    a {
      display: inline-block; padding: 10px 18px; border-radius: 9px; text-decoration: none;
      background: linear-gradient(110deg, #ffb300, #ff7300); color: #11151d; font-weight: 700; font-size: 13px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${ok ? "Yetkilendirme Başarılı" : "Bağlantı Hatası"}</div>
    <h1>${ok ? "Streamlabs Hesabınız Bağlandı" : "Streamlabs Bağlantısı Tamamlanamadı"}</h1>
    <p>${String(message || "").replace(/</g, "&lt;")}</p>
    <a href="${safeBase}#streamer-panel">Yayıncı Paneline Dön</a>
  </div>
  <script>
    (function () {
      var payload = ${safePayload};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, window.location.origin);
          setTimeout(function () { window.close(); }, 650);
          return;
        }
      } catch (e) {}
      setTimeout(function () { window.location.href = "${safeBase}#streamer-panel"; }, 1400);
    })();
  </script>
</body>
</html>`;
}

/* =========================================================
   1. OAUTH 2.0 ROUTES (Streamlabs Yetkilendirme Akışı)
   ========================================================= */
router.get("/auth/streamlabs", (req, res) => {
  const cfg = slClient.getConfig();
  if (!cfg.configured) {
    return res
      .status(400)
      .send(
        renderOAuthCallbackPage({
          ok: false,
          basePath: req.baseUrl,
          message:
            "Sunucuda STREAMLABS_CLIENT_ID ve STREAMLABS_CLIENT_SECRET tanımlı değil. .env dosyasını doldurup sunucuyu yeniden başlatın."
        })
      );
  }

  const state = crypto.randomBytes(24).toString("hex");
  const activeRedirectUri = resolveRedirectUri(req);
  req.session.slOAuthState = state;
  req.session.slOAuthCreatedAt = Date.now();
  req.session.slOAuthRedirectUri = activeRedirectUri;
  req.session.streamerId = getStreamerId(req);

  req.session.save(() => {
    const authUrl = slClient.buildAuthorizeUrl(state, activeRedirectUri);
    res.redirect(authUrl);
  });
});

router.get("/auth/streamlabs/callback", async (req, res) => {
  const { code, state, error, error_description: errorDesc } = req.query;
  const basePath = req.baseUrl || "";

  if (error) {
    return res.status(400).send(
      renderOAuthCallbackPage({
        ok: false,
        basePath,
        message: `Streamlabs yetkilendirme iptal edildi veya reddedildi: ${errorDesc || error}`
      })
    );
  }

  const expectedState = req.session.slOAuthState;
  const createdAt = req.session.slOAuthCreatedAt || 0;
  const savedRedirectUri = req.session.slOAuthRedirectUri || resolveRedirectUri(req);
  delete req.session.slOAuthState;
  delete req.session.slOAuthCreatedAt;
  delete req.session.slOAuthRedirectUri;

  if (!state || !expectedState || state !== expectedState || Date.now() - createdAt > 10 * 60 * 1000) {
    return res.status(400).send(
      renderOAuthCallbackPage({
        ok: false,
        basePath,
        message: "Güvenlik doğrulaması (OAuth state) başarısız veya zaman aşımına uğradı. Lütfen tekrar deneyin."
      })
    );
  }

  if (!code) {
    return res.status(400).send(
      renderOAuthCallbackPage({
        ok: false,
        basePath,
        message: "Streamlabs yetkilendirme kodu (code) alınamadı."
      })
    );
  }

  try {
    const tokenData = await slClient.exchangeCodeForToken(code, savedRedirectUri);
    const accessToken = tokenData.access_token;
    const refreshToken = tokenData.refresh_token || null;
    const expiresIn = tokenData.expires_in || 3600;

    let profile = {
      accountId: null,
      displayName: "Streamlabs Hesabı",
      platform: "Streamlabs",
      linkedPlatforms: [],
      avatar: null
    };
    try {
      const userRes = await slClient.getUserProfile(accessToken);
      profile = userRes.profile;
    } catch (userErr) {
      // Safe diagnostic (no token printed): check JWT sub/scopes & v1 fallback behavior
      try {
        const parts = String(accessToken || "").split(".");
        const jwtPayload = parts.length === 3 ? JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) : null;
        console.log("[Streamlabs OAuth Diagnostic]", {
          status: userErr.status,
          details: userErr.details,
          sub: jwtPayload && jwtPayload.sub,
          scopes: jwtPayload && jwtPayload.scopes
        });
      } catch {}
      if (userErr.status === 401 || String(userErr.message).toLowerCase().includes("beyaz")) {
        return res.status(401).send(
          renderOAuthCallbackPage({
            ok: false,
            basePath,
            message: userErr.message
          })
        );
      }
    }

    let hasSocketToken = false;
    try {
      const sock = await slClient.getSocketToken(accessToken);
      hasSocketToken = Boolean(sock && sock.socket_token);
    } catch {
      hasSocketToken = false;
    }

    const cfg = slClient.getConfig();
    const streamerId = getStreamerId(req);
    store.saveStreamlabsConnection(streamerId, {
      demoMode: false,
      ...profile,
      scopes: cfg.scopes,
      accessToken,
      refreshToken,
      expiresIn,
      hasSocketToken
    });

    return res.send(
      renderOAuthCallbackPage({
        ok: true,
        basePath,
        message: `${profile.displayName} hesabı Playsell ile başarıyla eşleştirildi. Bu pencere otomatik kapanacak.`,
        profile
      })
    );
  } catch (err) {
    return res.status(502).send(
      renderOAuthCallbackPage({
        ok: false,
        basePath,
        message: `Token değişimi başarısız oldu: ${err.message}`
      })
    );
  }
});

/* =========================================================
   2. STREAMLABS API ENDPOINTS (Durum, Demo, Alert, Test Bağışı)
   ========================================================= */
router.get("/api/streamlabs/status", (req, res) => {
  const cfg = slClient.getConfig();
  const status = store.getPublicStatus(getStreamerId(req));
  res.json({
    ok: true,
    oauthConfigured: cfg.configured,
    allowDemoMode: cfg.allowDemoMode,
    redirectUri: resolveRedirectUri(req),
    configuredScopes: cfg.scopes,
    ...status
  });
});

router.post("/api/streamlabs/demo-connect", (req, res) => {
  const cfg = slClient.getConfig();
  if (!cfg.allowDemoMode) {
    return res.status(403).json({ ok: false, message: "Demo modu bu sunucuda kapalı." });
  }
  const streamerId = getStreamerId(req);
  const nick = (req.body && req.body.nick && String(req.body.nick).trim()) || "BunnyMontana";

  store.saveStreamlabsConnection(streamerId, {
    demoMode: true,
    accountId: "demo_sl_90421",
    displayName: nick,
    platform: "Kick / Twitch (Demo)",
    linkedPlatforms: [
      { platform: "Twitch", name: nick },
      { platform: "Kick", name: nick.toLowerCase() }
    ],
    avatar: null,
    scopes: cfg.scopes,
    accessToken: null,
    refreshToken: null,
    expiresIn: 86400,
    hasSocketToken: true
  });

  res.json({
    ok: true,
    message: "Demo OAuth2 bağlantısı etkinleştirildi. Gerçek OBS/Streamlabs testleri için .env dosyasına Client ID & Secret ekleyebilirsiniz.",
    status: store.getPublicStatus(streamerId)
  });
});

router.post("/api/streamlabs/disconnect", (req, res) => {
  const streamerId = getStreamerId(req);
  store.disconnectStreamlabs(streamerId);
  res.json({
    ok: true,
    message: "Streamlabs hesap bağlantısı güvenli şekilde kaldırıldı.",
    status: store.getPublicStatus(streamerId)
  });
});

router.get("/api/streamlabs/alert-settings", (req, res) => {
  const rec = store.getStreamer(getStreamerId(req));
  res.json({ ok: true, alertSettings: rec.alertSettings });
});

router.put("/api/streamlabs/alert-settings", (req, res) => {
  const body = req.body || {};
  const mode = body.mode === "streamlabs_default" ? "streamlabs_default" : "custom";
  const messageTemplate = String(body.messageTemplate || "*{name}* *{amount} {currency}* bağışladı!").trim().slice(0, 180);
  const specialTextColor = /^#[0-9a-fA-F]{6}$/.test(String(body.specialTextColor || ""))
    ? String(body.specialTextColor)
    : "#ffb300";
  const durationMs = Math.min(15000, Math.max(2000, Number(body.durationMs) || 6000));
  const imageHref = String(body.imageHref || "").trim();
  const soundHref = String(body.soundHref || "").trim();
  const allowedCurrencies = ["TRY", "USD", "EUR"];
  const currency = allowedCurrencies.includes(String(body.currency || "TRY").toUpperCase())
    ? String(body.currency || "TRY").toUpperCase()
    : "TRY";
  const showUserMessage = body.showUserMessage !== false;
  const alsoRecordDonation = Boolean(body.alsoRecordDonation);

  if (!isValidOptionalHttpUrl(imageHref)) {
    return res.status(400).json({ ok: false, message: "Alert görsel/GIF adresi geçerli bir http(s) URL olmalıdır." });
  }
  if (!isValidOptionalHttpUrl(soundHref)) {
    return res.status(400).json({ ok: false, message: "Alert ses dosyası adresi geçerli bir http(s) URL olmalıdır." });
  }

  const updated = store.saveAlertSettings(getStreamerId(req), {
    mode,
    messageTemplate,
    specialTextColor,
    durationMs,
    imageHref,
    soundHref,
    currency,
    showUserMessage,
    alsoRecordDonation
  });

  res.json({
    ok: true,
    message: "Streamlabs bağış alert ayarlarınız kaydedildi.",
    alertSettings: updated.alertSettings
  });
});

router.post("/api/streamlabs/test-donation", async (req, res) => {
  const streamerId = getStreamerId(req);
  const body = req.body || {};

  const donorName = String(body.donorName || "PlaysellTest").trim().slice(0, 25);
  const amount = Number(body.amount);
  const message = String(body.message || "Playsell deneme bağışı!").trim().slice(0, 255);
  const sendType = ["alert", "donation", "both"].includes(body.sendType) ? body.sendType : "alert";

  if (!donorName) {
    return res.status(400).json({ ok: false, message: "Gönderen adı boş bırakılamaz." });
  }
  if (!Number.isFinite(amount) || amount < 1 || amount > 100000) {
    return res.status(400).json({ ok: false, message: "Geçerli bir deneme bağış tutarı girin (1 - 100.000)." });
  }

  try {
    const { demoMode, accessToken } = await ensureFreshAccessToken(streamerId);
    const rec = store.getStreamer(streamerId);
    const settings = {
      ...rec.alertSettings,
      ...(body.overrideSettings || {})
    };
    const currency = String(body.currency || settings.currency || "TRY").toUpperCase();
    const formattedTitle = slClient.renderAlertMessage(settings.messageTemplate, {
      donorName,
      amount: amount.toFixed(2).replace(/\.00$/, ""),
      currency
    });

    const apiCalls = [];

    if (demoMode) {
      // Gerçek Streamlabs API çağrısının birebir payload simülasyonu
      if (sendType === "alert" || sendType === "both") {
        apiCalls.push({
          endpoint: "POST /api/v2.0/alerts",
          simulated: true,
          payload: {
            type: "donation",
            message: formattedTitle,
            user_message: settings.showUserMessage ? message : undefined,
            duration: settings.durationMs,
            special_text_color: settings.specialTextColor,
            image_href: settings.imageHref || "(Streamlabs varsayılanı)",
            sound_href: settings.soundHref || "(Streamlabs varsayılanı)"
          }
        });
      }
      if (sendType === "donation" || sendType === "both") {
        apiCalls.push({
          endpoint: "POST /api/v2.0/donations",
          simulated: true,
          payload: {
            name: donorName,
            message,
            identifier: `playsell_test_${Date.now()}`,
            amount,
            currency,
            skip_alert: sendType === "both" ? "yes" : undefined
          }
        });
        store.appendDemoDonation(streamerId, {
          donation_id: `TEST-${Math.floor(1000 + Math.random() * 9000)}`,
          name: donorName,
          message,
          amount,
          currency,
          created_at: new Date().toISOString(),
          source: "test"
        });
      }
    } else {
      // CANLI STREAMLABS API v2.0 ÇAĞRILARI
      if (sendType === "donation") {
        const donationRes = await slClient.createDonation(accessToken, {
          name: donorName,
          message,
          identifier: `playsell_test_${Date.now()}`,
          amount,
          currency,
          skipAlert: false
        });
        apiCalls.push({ endpoint: "POST /api/v2.0/donations", simulated: false, response: donationRes });
      } else if (sendType === "alert") {
        const alertRes = await slClient.triggerCustomAlert(accessToken, {
          type: "donation",
          message: formattedTitle,
          userMessage: settings.showUserMessage ? message : "",
          durationMs: settings.durationMs,
          specialTextColor: settings.specialTextColor,
          imageHref: settings.imageHref,
          soundHref: settings.soundHref
        });
        apiCalls.push({ endpoint: "POST /api/v2.0/alerts", simulated: false, response: alertRes });
      } else if (sendType === "both") {
        const donationRes = await slClient.createDonation(accessToken, {
          name: donorName,
          message,
          identifier: `playsell_test_${Date.now()}`,
          amount,
          currency,
          skipAlert: true
        });
        const alertRes = await slClient.triggerCustomAlert(accessToken, {
          type: "donation",
          message: formattedTitle,
          userMessage: settings.showUserMessage ? message : "",
          durationMs: settings.durationMs,
          specialTextColor: settings.specialTextColor,
          imageHref: settings.imageHref,
          soundHref: settings.soundHref
        });
        apiCalls.push({ endpoint: "POST /api/v2.0/donations (skip_alert)", simulated: false, response: donationRes });
        apiCalls.push({ endpoint: "POST /api/v2.0/alerts", simulated: false, response: alertRes });
      }
    }

    const logEntry = {
      id: `LOG-${Date.now().toString().slice(-5)}`,
      at: new Date().toISOString(),
      donorName,
      amount,
      currency,
      message,
      formattedTitle,
      sendType,
      demoMode,
      ok: true,
      endpoints: apiCalls.map((c) => c.endpoint)
    };
    store.appendTestLog(streamerId, logEntry);

    res.json({
      ok: true,
      demoMode,
      message: demoMode
        ? "Demo modunda deneme bağışı tetiklendi! (Canlı OBS Alert Box için .env içine Streamlabs Client ID/Secret ekleyin.)"
        : "Deneme bağışı Streamlabs Alert Box ekranınıza başarıyla gönderildi!",
      preview: {
        formattedTitle,
        userMessage: settings.showUserMessage ? message : "",
        specialTextColor: settings.specialTextColor,
        durationMs: settings.durationMs,
        imageHref: settings.imageHref,
        soundHref: settings.soundHref
      },
      apiCalls,
      log: logEntry
    });
  } catch (err) {
    res.status(err.status || 502).json({
      ok: false,
      message: `Streamlabs gönderimi başarısız: ${err.message}`,
      details: err.details || null
    });
  }
});

router.get("/api/streamlabs/donations", async (req, res) => {
  const streamerId = getStreamerId(req);
  const rec = store.getStreamer(streamerId);

  if (!rec.streamlabs.connected) {
    return res.json({
      ok: true,
      source: "local",
      donations: rec.demoDonations
    });
  }

  if (rec.streamlabs.demoMode) {
    return res.json({
      ok: true,
      source: "demo",
      donations: rec.demoDonations
    });
  }

  try {
    const { accessToken } = await ensureFreshAccessToken(streamerId);
    const data = await slClient.getDonations(accessToken, { limit: 25 });
    const list = Array.isArray(data && data.data) ? data.data : [];
    const mapped = list.map((d) => ({
      donation_id: `SL-${d.donation_id || d.id || ""}`,
      name: d.name || "Anonim",
      message: d.message || "",
      amount: Number(d.amount || 0),
      currency: d.currency || "TRY",
      created_at: d.created_at
        ? typeof d.created_at === "number"
          ? new Date(d.created_at * 1000).toISOString()
          : d.created_at
        : new Date().toISOString(),
      source: "streamlabs"
    }));
    res.json({
      ok: true,
      source: "streamlabs",
      donations: mapped
    });
  } catch (err) {
    res.status(err.status || 502).json({
      ok: false,
      message: `Streamlabs bağış geçmişi alınamadı: ${err.message}`
    });
  }
});

/* =========================================================
   3. STATIC FRONTEND & MOUNT (/test + /)
   ========================================================= */
router.use(express.static(path.join(__dirname, "..", "public")));

// /test adresine sondaki "/" olmadan gelinirse göreli CSS/JS yolları için /test/ adresine yönlendir
app.get("/test", (req, res, next) => {
  if (req.originalUrl === "/test") return res.redirect(301, "/test/");
  return next();
});
app.use("/test", router);
app.use("/", router);

app.listen(PORT, () => {
  const cfg = slClient.getConfig();
  console.log(`\nPlaysell Streamlabs OAuth2 Sunucusu çalışıyor: http://localhost:${PORT}`);
  console.log(`İzinli Callback URL'ler: ${cfg.redirectUris.join(" | ")}`);
  console.log(`Streamlabs Canlı Mod: ${cfg.configured ? "AKTİF" : "PASİF (.env içinde Client ID/Secret bekleniyor — Demo modu açık)"}\n`);
});
