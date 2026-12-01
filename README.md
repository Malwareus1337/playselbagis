# Playsell — Streamlabs OAuth 2.0, Alert Editörü ve Deneme Bağışı

Yayıncılardan manuel API anahtarı veya Socket Token istemeden, **Streamlabs OAuth 2.0 (v2.0)** ile tek tıkla hesap bağlama, bağış alertlerini özelleştirme ve Yayıncı Paneli üzerinden deneme bağışı gönderme uygulaması.

## Özellikler

- **Streamlabs OAuth 2.0 Akışı (`GET /auth/streamlabs` -> `/auth/streamlabs/callback`)**
  - CSRF `state` doğrulaması ve popup tabanlı kesintisiz yetkilendirme.
  - `access_token` ve `refresh_token` sunucuda **AES-256-GCM** ile şifrelenerek saklanır; tarayıcıya hiçbir zaman sızdırılmaz.
  - Süresi dolan token'lar `refresh_token` ile otomatik yenilenir.
  - İstenen izinler (scopes): `donations.read donations.create alerts.create socket.token`.
- **Streamlabs Alert & Test Stüdyosu (Yayıncı Paneli -> `Streamlabs Alert & Test`)**
  - Mesaj şablonu (`*{name}* *{amount} {currency}* bağışladı!`), vurgu rengi (`special_text_color`), ekranda kalma süresi (`duration`), özel GIF/görsel (`image_href`), özel ses (`sound_href`), para birimi (`TRY`/`USD`/`EUR`) düzenleme ve canlı OBS Alert Box önizlemesi.
  - **Deneme Bağışı Gönderme (`POST /api/streamlabs/test-donation`)**:
    - `Sadece Test Alerti` (`POST /api/v2.0/alerts`) — gelir istatistiğini etkilemeden özel ayarlarla OBS'de anında alert tetikler.
    - `Deneme Bağışı` (`POST /api/v2.0/donations`) — Streamlabs hesabına test bağışı kaydeder ve Streamlabs varsayılan Alert Box'ını tetikler.
    - `Kayıt + Özel Alert` — `skip_alert: "yes"` ile bağış kaydı açıp özel Playsell alertini tetikler.
- **Bağış Geçmişi Senkronizasyonu (`GET /api/streamlabs/donations`)**
  - `Bağışlar` sekmesinde Streamlabs API'den gelen bağışları tek tıkla çeker.

## Kurulum & Çalıştırma

```bash
npm install
npm start
```

Sunucu varsayılan olarak `http://localhost:3456` adresinde başlar.

## Gerçek Streamlabs OAuth2 Bilgilerini Bağlama

1. [Streamlabs API Settings](https://streamlabs.com/dashboard#/settings/api-settings) sayfasından **Register an App** oluşturun.
2. **Redirect URI** alanına şunu ekleyin:
   ```text
   http://localhost:3456/auth/streamlabs/callback
   ```
   *(Canlı sunucuda `https://playsel.com/auth/streamlabs/callback` olarak güncelleyin.)*
3. Streamlabs'in verdiği **Client ID** ve **Client Secret** bilgilerini `.env` dosyasına yapıştırıp sunucuyu yeniden başlatın:
   ```env
   STREAMLABS_CLIENT_ID=your_client_id
   STREAMLABS_CLIENT_SECRET=your_client_secret
   STREAMLABS_REDIRECT_URI=http://localhost:3456/auth/streamlabs/callback
   ```

> **Not:** `.env` dosyasında henüz Client ID/Secret tanımlı değilken tüm arayüzü ve API akışını **Demo OAuth2** modu ile yerelde test edebilirsiniz.

## Önemli Streamlabs API Notu

Streamlabs'in herkese açık OAuth2 API'si, yayıncının Streamlabs.com içindeki dahili Alert Box ayarlarını doğrudan `GET/PUT` ile okuyup üzerine yazacak bir uç nokta sunmaz. Bu nedenle bu mimari iki seçeneği birlikte destekler:
1. **Özel Playsell Alerti (`POST /api/v2.0/alerts`):** Yayıncı alert görünümünü (mesaj, renk, süre, GIF, ses) Playsell Yayıncı Paneli'nde düzenler ve her gerçek/deneme bağışında bu ayarlar Streamlabs Alert Box'a gönderilir.
2. **Streamlabs Varsayılanı (`POST /api/v2.0/donations`):** Bağış Streamlabs'e iletilir ve yayıncının Streamlabs'te kendi oluşturduğu varsayılan Alert Box tasarımı tetiklenir.
