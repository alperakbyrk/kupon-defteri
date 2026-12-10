// Kupon Defteri — fotoğraftan kupon okuma sunucusu (Cloudflare Worker)
// Cloudflare panelinde Worker'ın koduna olduğu gibi yapıştır.
// Gerekli gizli ayar: ANTHROPIC_API_KEY  (Settings → Variables and Secrets → Add → Type: Secret)
// İsteğe bağlı: LIMITS adında bir KV namespace bağlarsan kişi başı günlük sınır uygulanır.

const FIREBASE_PROJECT_ID = 'kupon-defteri-9da8c';
const ALLOWED_ORIGINS = ['https://alperakbyrk.github.io'];
const MODEL = 'claude-haiku-5-5';
const DAILY_LIMIT = 40; // kişi başı günlük fotoğraf (LIMITS bağlıysa)

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwksCache = { keys: null, exp: 0 };

function cors(origin) {
  const ok = ALLOWED_ORIGINS.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
const json = (obj, status, origin) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(origin) } });

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = s => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function getKeys() {
  if (jwksCache.keys && Date.now() < jwksCache.exp) return jwksCache.keys;
  const r = await fetch(JWKS_URL);
  if (!r.ok) throw new Error('jwks');
  const j = await r.json();
  const m = /max-age=(\d+)/.exec(r.headers.get('Cache-Control') || '');
  jwksCache = { keys: j.keys || [], exp: Date.now() + (m ? Number(m[1]) * 1000 : 3600e3) };
  return jwksCache.keys;
}

// Firebase giriş jetonunu doğrula; geçerliyse kullanıcının uid'sini döndür
async function verifyFirebaseToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch (e) { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) return null;
  if (payload.iss !== 'https://securetoken.google.com/' + FIREBASE_PROJECT_ID) return null;
  if (!payload.sub || typeof payload.sub !== 'string') return null;
  if (!(payload.exp > now) || !(payload.iat <= now + 60)) return null;
  const jwk = (await getKeys()).find(k => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  return ok ? payload.sub : null;
}

function parseJson(t) {
  try { return JSON.parse(t); } catch (e) {}
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (m) { try { return JSON.parse(m[1]); } catch (e) {} }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {} }
  return null;
}
const istDate = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== 'POST') return json({ error: 'method' }, 405, origin);
    if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, 403, origin);
    if (!env.ANTHROPIC_API_KEY) return json({ error: 'config' }, 500, origin);

    const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    let uid = null;
    try { uid = await verifyFirebaseToken(token); } catch (e) { uid = null; }
    if (!uid) return json({ error: 'auth' }, 401, origin);

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'body' }, 400, origin); }
    const img = body && body.image;
    if (typeof img !== 'string' || img.length < 100 || img.length > 6000000) return json({ error: 'image' }, 400, origin);

    // kişi başı günlük sınır (LIMITS KV bağlıysa)
    if (env.LIMITS) {
      const k = 'n:' + uid + ':' + istDate();
      const n = Number(await env.LIMITS.get(k)) || 0;
      if (n >= DAILY_LIMIT) return json({ error: 'limit' }, 429, origin);
      await env.LIMITS.put(k, String(n + 1), { expirationTtl: 172800 });
    }

    const prompt = 'Bu fotoğraf bir spor bahis kuponu (iddaa, Nesine, Bilyoner, Misli vb. olabilir). Kupondaki bilgileri oku ve YALNIZCA şu biçimde bir JSON nesnesi döndür:\n' +
      '{"date":"YYYY-MM-DD" ya da null,"stake":sayı ya da null,"total":sayı ya da null,"matches":[{"n":"Ev Sahibi - Deplasman","p":"tahmin","o":1.85,"lg":"lig"}]}\n' +
      'Kurallar: stake = kupon için ödenen toplam tutar (TL). total = kupondaki toplam oran. o = o maçın oranı, ondalık sayı (1,85 ise 1.85). ' +
      'n = takımlar "Ev Sahibi - Deplasman" biçiminde. p = bahis türü ve seçim, kısa (örn. "MS 1", "MS X", "KG Var", "2,5 Üst", "İY 2", "Çifte Şans 1-X"). ' +
      'date = kuponun oynandığı ya da maçların oynandığı tarih; görünmüyorsa null. Okuyamadığın alanı null bırak, asla uydurma. ' +
      'lg = maçın ligi; kuponda yazıyorsa onu, yazmıyorsa takımlara göre bildiğin ligi şu listeden AYNEN seç: Süper Lig, 1. Lig, Türkiye Kupası, Şampiyonlar Ligi, Avrupa Ligi, Konferans Ligi, Premier Lig, La Liga, Serie A, Bundesliga, Ligue 1, Diğer. Emin değilsen "Diğer" yaz. ' +
      'Fotoğraf bir bahis kuponu değilse {"matches":[]} döndür. Bugünün tarihi: ' + istDate() + '.';

    let r;
    try {
      r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: MODEL, max_tokens: 2000,
          messages: [{ role: 'user', content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img } },
            { type: 'text', text: prompt }
          ] }]
        })
      });
    } catch (e) { return json({ error: 'upstream' }, 502, origin); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: 'upstream', detail: (j.error && j.error.message) || r.status }, 502, origin);
    const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
    const out = parseJson(text);
    if (!out || typeof out !== 'object') return json({ error: 'parse' }, 502, origin);
    return json(out, 200, origin);
  }
};
