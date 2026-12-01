const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "streamers.json");

function getEncryptionKey() {
  const raw = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET || "playsell-fallback-dev-key";
  return crypto.createHash("sha256").update(String(raw)).digest();
}

function encryptSecret(plainText) {
  if (!plainText) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptSecret(payload) {
  if (!payload || typeof payload !== "string") return null;
  const parts = payload.split(":");
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(),
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

const DEFAULT_ALERT_SETTINGS = {
  mode: "custom", // "custom" -> POST /alerts (özelleştirilebilir), "streamlabs_default" -> POST /donations
  messageTemplate: "*{name}* *{amount} {currency}* bağışladı!",
  specialTextColor: "#ffb300",
  durationMs: 6000,
  imageHref: "",
  soundHref: "",
  currency: "TRY",
  showUserMessage: true,
  alsoRecordDonation: false
};

function createDefaultRecord(streamerId) {
  return {
    streamerId,
    streamlabs: {
      connected: false,
      demoMode: false,
      accountId: null,
      displayName: null,
      platform: null,
      linkedPlatforms: [],
      avatar: null,
      scopes: [],
      connectedAt: null,
      tokenExpiresAt: null,
      accessTokenEnc: null,
      refreshTokenEnc: null,
      hasSocketToken: false
    },
    alertSettings: { ...DEFAULT_ALERT_SETTINGS },
    testLogs: [],
    demoDonations: [
      {
        donation_id: "DN-4892",
        name: "Kaan_TR",
        message: "Harika yayın abi, clutch efsaneydi! Başarılar.",
        amount: 250,
        currency: "TRY",
        created_at: "2026-11-24T01:42:00Z",
        source: "playsell"
      },
      {
        donation_id: "DN-4889",
        name: "EceM_GG",
        message: "Bir kahve benden, iyi yayınlar :)",
        amount: 50,
        currency: "TRY",
        created_at: "2026-11-23T23:18:00Z",
        source: "playsell"
      },
      {
        donation_id: "DN-4874",
        name: "DarkValkyrie",
        message: "Sonraki maç Jett oyna lütfen!",
        amount: 100,
        currency: "TRY",
        created_at: "2026-11-22T21:55:00Z",
        source: "playsell"
      },
      {
        donation_id: "DN-4861",
        name: "MertCan35",
        message: "Playsell'den VP aldım geldim, selamlar.",
        amount: 75,
        currency: "TRY",
        created_at: "2026-11-21T20:10:00Z",
        source: "playsell"
      }
    ]
  };
}

function readAll() {
  try {
    if (!fs.existsSync(DATA_FILE)) return {};
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function writeAll(db) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), "utf8");
}

function getStreamer(streamerId = "default-streamer") {
  const db = readAll();
  if (!db[streamerId]) {
    db[streamerId] = createDefaultRecord(streamerId);
    writeAll(db);
  }
  const rec = db[streamerId];
  rec.alertSettings = { ...DEFAULT_ALERT_SETTINGS, ...(rec.alertSettings || {}) };
  if (!Array.isArray(rec.testLogs)) rec.testLogs = [];
  if (!Array.isArray(rec.demoDonations)) rec.demoDonations = createDefaultRecord(streamerId).demoDonations;
  return rec;
}

function saveStreamer(streamerId, updater) {
  const db = readAll();
  const current = db[streamerId] || createDefaultRecord(streamerId);
  const updated = typeof updater === "function" ? updater(current) : { ...current, ...updater };
  db[streamerId] = updated;
  writeAll(db);
  return updated;
}

function saveStreamlabsConnection(streamerId, payload) {
  return saveStreamer(streamerId, (rec) => {
    const expiresInSec = Number(payload.expiresIn || 3600);
    rec.streamlabs = {
      connected: true,
      demoMode: Boolean(payload.demoMode),
      accountId: payload.accountId || null,
      displayName: payload.displayName || "Streamlabs Yayıncısı",
      platform: payload.platform || "Streamlabs",
      linkedPlatforms: Array.isArray(payload.linkedPlatforms) ? payload.linkedPlatforms : [],
      avatar: payload.avatar || null,
      scopes: Array.isArray(payload.scopes) ? payload.scopes : [],
      connectedAt: new Date().toISOString(),
      tokenExpiresAt: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
      accessTokenEnc: payload.accessToken ? encryptSecret(payload.accessToken) : null,
      refreshTokenEnc: payload.refreshToken ? encryptSecret(payload.refreshToken) : null,
      hasSocketToken: Boolean(payload.hasSocketToken)
    };
    return rec;
  });
}

function updateStreamlabsTokens(streamerId, { accessToken, refreshToken, expiresIn }) {
  return saveStreamer(streamerId, (rec) => {
    const expiresInSec = Number(expiresIn || 3600);
    rec.streamlabs.accessTokenEnc = encryptSecret(accessToken);
    if (refreshToken) {
      rec.streamlabs.refreshTokenEnc = encryptSecret(refreshToken);
    }
    rec.streamlabs.tokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 60) * 1000;
    return rec;
  });
}

function disconnectStreamlabs(streamerId) {
  return saveStreamer(streamerId, (rec) => {
    rec.streamlabs = createDefaultRecord(streamerId).streamlabs;
    return rec;
  });
}

function getDecryptedTokens(streamerId) {
  const rec = getStreamer(streamerId);
  return {
    accessToken: decryptSecret(rec.streamlabs.accessTokenEnc),
    refreshToken: decryptSecret(rec.streamlabs.refreshTokenEnc),
    tokenExpiresAt: rec.streamlabs.tokenExpiresAt
  };
}

function saveAlertSettings(streamerId, patch) {
  return saveStreamer(streamerId, (rec) => {
    rec.alertSettings = {
      ...DEFAULT_ALERT_SETTINGS,
      ...rec.alertSettings,
      ...patch
    };
    return rec;
  });
}

function appendTestLog(streamerId, logEntry) {
  return saveStreamer(streamerId, (rec) => {
    rec.testLogs = [logEntry, ...(rec.testLogs || [])].slice(0, 20);
    return rec;
  });
}

function appendDemoDonation(streamerId, donation) {
  return saveStreamer(streamerId, (rec) => {
    rec.demoDonations = [donation, ...(rec.demoDonations || [])].slice(0, 50);
    return rec;
  });
}

function getPublicStatus(streamerId) {
  const rec = getStreamer(streamerId);
  const sl = rec.streamlabs;
  return {
    connected: Boolean(sl.connected),
    demoMode: Boolean(sl.demoMode),
    profile: sl.connected
      ? {
          accountId: sl.accountId,
          displayName: sl.displayName,
          platform: sl.platform,
          linkedPlatforms: sl.linkedPlatforms || [],
          avatar: sl.avatar,
          connectedAt: sl.connectedAt,
          hasSocketToken: Boolean(sl.hasSocketToken)
        }
      : null,
    scopes: sl.scopes || [],
    alertSettings: rec.alertSettings,
    recentLogs: rec.testLogs || []
  };
}

module.exports = {
  DEFAULT_ALERT_SETTINGS,
  getStreamer,
  saveStreamlabsConnection,
  updateStreamlabsTokens,
  disconnectStreamlabs,
  getDecryptedTokens,
  saveAlertSettings,
  appendTestLog,
  appendDemoDonation,
  getPublicStatus
};
