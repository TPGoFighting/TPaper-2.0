const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Billing ledger: pass stacking, credits fulfillment, webhook verification, and freemium credits fallback', async () => {
  const prevCwd = process.cwd();
  const prevSecret = process.env.TP_PAY_APP_SECRET;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpaper-billing-test-'));
  process.chdir(tmpDir);
  process.env.TP_PAY_APP_SECRET = 'billing-test-secret-xyz';

  try {
    const { db } = require('../lib/db');
    const { DEFAULT_ADMIN_EMAIL } = require('../lib/auth');
    const { enforceBillingAndPlatformGuard, updateSystemConfig } = require('../lib/admin');
    const {
      fulfillBillingOrder,
      getBillingOrderByOutTradeNo,
      hasActiveMembership,
    } = require('../lib/billing');
    const { POST: webhookPost } = require('../app/api/billing/webhook/route');

    const nowIso = new Date().toISOString();
    const now = Date.now();
    db.prepare(
      'INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('admin-b', 'Admin', DEFAULT_ADMIN_EMAIL, 1, nowIso, nowIso);
    db.prepare(
      'INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('buyer-1', 'Buyer', 'buyer@example.com', 1, nowIso, nowIso);

    // 1. hasActiveMembership handles null legacy expiry vs future vs expired
    assert.equal(hasActiveMembership('pro', null, now), true);
    assert.equal(hasActiveMembership('pro', now + 60_000, now), true);
    assert.equal(hasActiveMembership('pro', now - 1_000, now), false);
    assert.equal(hasActiveMembership('free', now + 60_000, now), false);

    // 2. Time-pass order fulfillment stacks days cleanly and is strictly idempotent
    db.prepare(`
      INSERT INTO billing_orders (
        id, out_trade_no, user_id, sku_code, title, amount_fen, provider, status,
        grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
    `).run('ord-pass-1', 'TP_PASS_1', 'buyer-1', 'pass_7d', '7 天冲刺卡', 990, 'douyin', 7, 0, 'pro', now + 600_000, now, now);

    const f1 = fulfillBillingOrder('TP_PASS_1', 'dy_tx_1');
    assert.equal(f1.fulfilled, true);
    assert.equal(f1.order.status, 'paid');
    const p1 = db.prepare('SELECT membership_tier, membership_expires_at, credits FROM user_profiles WHERE user_id = ?').get('buyer-1');
    assert.equal(p1.membership_tier, 'pro');
    assert.ok(p1.membership_expires_at >= now + 7 * 86_400_000 - 5_000);

    // Repeat fulfillment is rejected idempotently
    const f1Repeat = fulfillBillingOrder('TP_PASS_1', 'dy_tx_1');
    assert.equal(f1Repeat.fulfilled, false);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM entitlement_ledger WHERE source_id = ?').get('ord-pass-1').c, 1);

    // Stack another 30-day VIP pass onto existing active expiry
    db.prepare(`
      INSERT INTO billing_orders (
        id, out_trade_no, user_id, sku_code, title, amount_fen, provider, status,
        grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?)
    `).run('ord-pass-2', 'TP_PASS_2', 'buyer-1', 'pass_30d', '30 天月度通票', 1990, 'wechat_manual', 30, 0, 'vip', now + 600_000, now, now);

    const f2 = fulfillBillingOrder('TP_PASS_2', 'manual_ok');
    assert.equal(f2.fulfilled, true);
    const p2 = db.prepare('SELECT membership_tier, membership_expires_at FROM user_profiles WHERE user_id = ?').get('buyer-1');
    assert.equal(p2.membership_tier, 'vip');
    assert.ok(p2.membership_expires_at >= p1.membership_expires_at + 30 * 86_400_000 - 1_000);

    // 3. Signed webhook grants credits package, rejects bad signature / tampered body / amount mismatch
    db.prepare(`
      INSERT INTO billing_orders (
        id, out_trade_no, user_id, sku_code, title, amount_fen, provider, status,
        grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
    `).run('ord-cred-1', 'TP_CRED_1', 'buyer-1', 'credits_15', '15 次点数包', 1290, 'alipay_manual', 0, 15, '', now + 600_000, now, now);

    const badSigRes = await webhookPost(new Request('http://127.0.0.1/api/billing/webhook', {
      method: 'POST',
      headers: { 'x-tppay-timestamp': String(Date.now()), 'x-tppay-signature': 'deadbeef' },
      body: JSON.stringify({ eventType: 'order.paid', outTradeNo: 'TP_CRED_1', amountFen: 1290 }),
    }));
    assert.equal(badSigRes.status, 401);

    const signHook = (rawBody, ts = String(Date.now())) => ({
      'content-type': 'application/json',
      'x-tppay-timestamp': ts,
      'x-tppay-signature': crypto.createHmac('sha256', 'billing-test-secret-xyz').update(`${ts}\n${rawBody}`).digest('hex'),
    });

    const mismatchBody = JSON.stringify({ eventId: 'e1', eventType: 'order.paid', outTradeNo: 'TP_CRED_1', amountFen: 1 });
    const mismatchRes = await webhookPost(new Request('http://127.0.0.1/api/billing/webhook', {
      method: 'POST',
      headers: signHook(mismatchBody),
      body: mismatchBody,
    }));
    assert.equal(mismatchRes.status, 400);

    const okBody = JSON.stringify({ eventId: 'e2', eventType: 'order.paid', outTradeNo: 'TP_CRED_1', amountFen: 1290, transactionId: 'ali_1' });
    const okRes = await webhookPost(new Request('http://127.0.0.1/api/billing/webhook', {
      method: 'POST',
      headers: signHook(okBody),
      body: okBody,
    }));
    assert.equal(okRes.status, 200);
    assert.equal(getBillingOrderByOutTradeNo('TP_CRED_1').status, 'paid');
    assert.equal(db.prepare('SELECT credits FROM user_profiles WHERE user_id = ?').get('buyer-1').credits, 15);

    // 4. Expired membership falls back to free daily quota -> credits -> 402 PAYMENT_REQUIRED
    db.prepare('UPDATE user_profiles SET membership_expires_at = ?, credits = 1 WHERE user_id = ?').run(now - 5_000, 'buyer-1');
    updateSystemConfig({
      billing: { mode: 'freemium', freeDailyUploadLimit: 1, creditsPerUpload: 1 },
    }, { id: 'admin-b', email: DEFAULT_ADMIN_EMAIL });

    const buyerSession = { user: { id: 'buyer-1', email: 'buyer@example.com', emailVerified: true } };
    // First call uses daily free quota
    assert.equal(enforceBillingAndPlatformGuard(buyerSession, 'upload'), null);
    assert.equal(db.prepare('SELECT credits FROM user_profiles WHERE user_id = ?').get('buyer-1').credits, 1);
    // Second call uses 1 credit fallback
    assert.equal(enforceBillingAndPlatformGuard(buyerSession, 'upload'), null);
    assert.equal(db.prepare('SELECT credits FROM user_profiles WHERE user_id = ?').get('buyer-1').credits, 0);
    // Third call hits 402 with PAYMENT_REQUIRED & pricingUrl
    const blocked = enforceBillingAndPlatformGuard(buyerSession, 'upload');
    assert.equal(blocked?.status, 402);
    const blockedBody = await blocked.json();
    assert.equal(blockedBody.code, 'PAYMENT_REQUIRED');
    assert.equal(blockedBody.pricingUrl, '/pricing');
  } finally {
    process.chdir(prevCwd);
    if (prevSecret === undefined) delete process.env.TP_PAY_APP_SECRET;
    else process.env.TP_PAY_APP_SECRET = prevSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
