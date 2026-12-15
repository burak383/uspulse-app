import crypto from 'node:crypto';
import { Router } from 'express';
import db from '../db';
import { getEntitlement } from '../middleware/subscription';

const router = Router();

// Yalnızca SAHİBİN kullandığı küçük yönetim uçları: bir kullanıcının e-postasından
// çiftinin kimliğini bulmak ve o çifte elle (mağazadan bağımsız) ücretsiz
// abonelik erişimi vermek/geri almak. Mobil uygulama bunları KULLANMAZ.
//
// Güvenlik: Render'da ADMIN_SECRET ortam değişkeni (en az 24 karakter, rastgele)
// ayarlanmadıkça tüm uçlar 501 döner (güvenli varsayılan). İstekler
// `Authorization: Bearer <ADMIN_SECRET>` başlığıyla yapılmalı.
const ADMIN_SECRET = (process.env.ADMIN_SECRET || '').trim();
const MIN_SECRET_LENGTH = 24;
const MANUAL_PLATFORM = 'MANUAL';
const MANUAL_PRODUCT_ID = 'manual_grant';
const MAX_GRANT_DAYS = 3650;

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

router.use((req, res, next) => {
  if (ADMIN_SECRET.length < MIN_SECRET_LENGTH) {
    return res.status(501).json({ error: 'Yönetim uçları bu sunucuda yapılandırılmamış.' });
  }
  const authHeader = req.headers.authorization || '';
  if (!safeCompare(authHeader, `Bearer ${ADMIN_SECRET}`)) {
    return res.status(401).json({ error: 'Yetkisiz.' });
  }
  next();
});

interface UserLookupRow {
  id: string;
  email: string;
  name: string | null;
  couple_id: string | null;
}

function findUserByEmail(emailRaw: unknown): UserLookupRow | null {
  if (typeof emailRaw !== 'string') return null;
  const email = emailRaw.trim().toLowerCase();
  if (!email) return null;
  const row = db
    .prepare('SELECT id, email, name, couple_id FROM users WHERE lower(email) = ?')
    .get(email) as UserLookupRow | undefined;
  return row ?? null;
}

// POST /api/admin/lookup  { email }
// -> kullanıcının çift kimliğini (RevenueCat app_user_id ile aynı) ve mevcut
//    abonelik/deneme durumunu döner.
router.post('/lookup', (req, res) => {
  const user = findUserByEmail(req.body?.email);
  if (!user) return res.status(404).json({ error: 'Bu e-postayla kullanıcı bulunamadı.' });
  res.json({
    email: user.email,
    name: user.name,
    coupleId: user.couple_id,
    entitlement: user.couple_id ? getEntitlement(user.couple_id) : null,
  });
});

// POST /api/admin/grant  { email, days, force? }
// -> çiftin aboneliğini `days` gün boyunca aktif yapar (webhook'tan bağımsız).
//    Çiftin gerçek bir mağaza aboneliği hâlâ geçerliyse (MANUAL değil) ve
//    force verilmediyse onu ezmemek için reddeder.
router.post('/grant', (req, res) => {
  const user = findUserByEmail(req.body?.email);
  if (!user) return res.status(404).json({ error: 'Bu e-postayla kullanıcı bulunamadı.' });
  if (!user.couple_id) {
    return res.status(409).json({ error: 'Kullanıcı henüz bir partnerle eşleşmemiş, çift kimliği yok.' });
  }
  const days = Number(req.body?.days);
  if (!Number.isFinite(days) || !Number.isInteger(days) || days < 1 || days > MAX_GRANT_DAYS) {
    return res.status(400).json({ error: `days 1 ile ${MAX_GRANT_DAYS} arasında bir tam sayı olmalı.` });
  }

  const current = getEntitlement(user.couple_id);
  if (
    current.subscriptionActive &&
    current.subscriptionPlatform !== MANUAL_PLATFORM &&
    req.body?.force !== true
  ) {
    return res.status(409).json({
      error: 'Bu çiftin geçerli bir mağaza aboneliği var; ezmemek için reddedildi. Yine de istiyorsan force: true gönder.',
      entitlement: current,
    });
  }

  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `UPDATE couples
     SET subscription_active = 1,
         subscription_expires_at = ?,
         subscription_product_id = ?,
         subscription_platform = ?
     WHERE id = ?`,
  ).run(expiresAt, MANUAL_PRODUCT_ID, MANUAL_PLATFORM, user.couple_id);

  res.json({ ok: true, coupleId: user.couple_id, expiresAt, entitlement: getEntitlement(user.couple_id) });
});

// POST /api/admin/revoke  { email }
// -> yalnızca elle verilmiş (MANUAL) erişimi kapatır; gerçek mağaza aboneliğine dokunmaz.
router.post('/revoke', (req, res) => {
  const user = findUserByEmail(req.body?.email);
  if (!user) return res.status(404).json({ error: 'Bu e-postayla kullanıcı bulunamadı.' });
  if (!user.couple_id) {
    return res.status(409).json({ error: 'Kullanıcı henüz bir partnerle eşleşmemiş.' });
  }
  const result = db
    .prepare(
      `UPDATE couples
       SET subscription_active = 0
       WHERE id = ? AND subscription_platform = ?`,
    )
    .run(user.couple_id, MANUAL_PLATFORM);
  res.json({ ok: true, revoked: result.changes > 0, entitlement: getEntitlement(user.couple_id) });
});

export default router;
