require('sucrase/register');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Alipay webpay: amount precision, pageExec, async notify verification/idempotency, query mapping, and cumulative refund guard', async () => {
  const prevCwd = process.cwd();
  const prevSandboxPath = process.env.ALIPAY_SANDBOX_CONFIG_PATH;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpaper-alipay-test-'));
  const tmpSandboxPath = path.join(tmpDir, '.alipay-sandbox.json');
  fs.writeFileSync(
    tmpSandboxPath,
    JSON.stringify({
      appIds: [
        {
          appId: '2021000000000001',
          appPrivatePkcsKey: 'TEST_PKCS1_KEY',
          alipayPublicKey: 'TEST_ALIPAY_PUBLIC_KEY',
          pid: '2088100000000001',
        },
      ],
    }),
    { mode: 0o600 },
  );

  process.chdir(tmpDir);
  process.env.ALIPAY_SANDBOX_CONFIG_PATH = tmpSandboxPath;

  try {
    const { db } = require('../lib/db');
    const {
      fenToYuanString,
      yuanStringToFen,
      createAlipayPagePayForm,
      queryAlipayTrade,
      syncAlipayOrderStatus,
      refundAlipayTrade,
      queryAlipayRefund,
      processAlipayNotification,
      getAlipayConfig,
      createAlipayPayFormUrl,
      verifyAlipayPayFormToken,
    } = require('../lib/alipay');
    const { getBillingOrderByOutTradeNo } = require('../lib/billing');
    const { POST: notifyPost } = require('../app/api/alipay/notify/route');

    // 1. Fixed-point amount formatting & parsing
    assert.equal(fenToYuanString(0), '0.00');
    assert.equal(fenToYuanString(990), '9.90');
    assert.equal(fenToYuanString(1990), '19.90');
    assert.equal(yuanStringToFen('9.90'), 990);
    assert.equal(yuanStringToFen('19.9'), 1990);
    assert.equal(yuanStringToFen('168'), 16800);
    assert.equal(yuanStringToFen('-1.00'), null);
    assert.equal(yuanStringToFen('1.234'), null);

    // 2. Sandbox config loads directly without placeholder fallback
    const cfg = getAlipayConfig();
    assert.equal(cfg.mode, 'sandbox');
    assert.equal(cfg.appId, '2021000000000001');
    assert.equal(cfg.keyType, 'PKCS1');
    assert.equal(cfg.sellerId, '2088100000000001');
    assert.equal(cfg.configPath, tmpSandboxPath);

    // Production mode must fail closed instead of falling back to sandbox config
    const prevMode = process.env.ALIPAY_MODE;
    const prevAppId = process.env.ALIPAY_APP_ID;
    const prevPriv = process.env.ALIPAY_PRIVATE_KEY;
    const prevPub = process.env.ALIPAY_PUBLIC_KEY;
    try {
      process.env.ALIPAY_MODE = 'production';
      process.env.ALIPAY_APP_ID = '2021007130699407';
      process.env.ALIPAY_PUBLIC_KEY = 'TEST_PUB';
      delete process.env.ALIPAY_PRIVATE_KEY;
      assert.throws(() => getAlipayConfig(), /支付宝生产环境配置不完整/);
    } finally {
      if (prevMode === undefined) delete process.env.ALIPAY_MODE;
      else process.env.ALIPAY_MODE = prevMode;
      if (prevAppId === undefined) delete process.env.ALIPAY_APP_ID;
      else process.env.ALIPAY_APP_ID = prevAppId;
      if (prevPriv === undefined) delete process.env.ALIPAY_PRIVATE_KEY;
      else process.env.ALIPAY_PRIVATE_KEY = prevPriv;
      if (prevPub === undefined) delete process.env.ALIPAY_PUBLIC_KEY;
      else process.env.ALIPAY_PUBLIC_KEY = prevPub;
    }

    // 3. pageExec passes POST, returnUrl, omits notifyUrl when unset
    const pageCalls = [];
    const mockClient = {
      pageExec(method, httpMethod, opts) {
        pageCalls.push({ method, httpMethod, opts });
        return '<form method="post" action="https://openapi-sandbox.dl.alipaydev.com/gateway.do"></form>';
      },
      async exec() {
        return { code: '10000' };
      },
      checkNotifySignV2(params) {
        return params.sign === 'VALID_SIG';
      },
    };

    const form1 = createAlipayPagePayForm(
      {
        outTradeNo: 'TP_ORDER_1',
        totalAmountFen: 1990,
        subject: 'TransPaper 30 天月度通票',
        returnUrl: 'http://127.0.0.1:3000/payment/alipay/return',
      },
      mockClient,
    );
    assert.ok(form1.formHtml.includes('<form'));
    assert.equal(pageCalls[0].method, 'alipay.trade.page.pay');
    assert.equal(pageCalls[0].httpMethod, 'POST');
    assert.equal('notifyUrl' in pageCalls[0].opts, false);
    assert.equal(pageCalls[0].opts.bizContent.product_code, 'FAST_INSTANT_TRADE_PAY');
    assert.equal(pageCalls[0].opts.bizContent.total_amount, '19.90');

    // Seed user & pending order
    const nowIso = new Date().toISOString();
    const now = Date.now();
    db.prepare(
      'INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('ali-u1', 'Ali Buyer', 'alibuyer@example.com', 1, nowIso, nowIso);
    db.prepare(`
      INSERT INTO billing_orders (
        id, out_trade_no, user_id, sku_code, title, amount_fen, provider, status,
        grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
    `).run('ord-ali-1', 'TP_ALI_1', 'ali-u1', 'pass_30d', '30 天月度通票', 1990, 'alipay_web', 30, 0, 'pro', now + 600_000, now, now);

    // Signed short-lived mobile payUrl token verification
    const payUrl = createAlipayPayFormUrl('TP_ALI_1', 60_000);
    const parsedPayUrl = new URL(payUrl, 'https://tpaper.tpgofighting.top');
    const expParam = parsedPayUrl.searchParams.get('exp');
    const sigParam = parsedPayUrl.searchParams.get('sig');
    assert.equal(verifyAlipayPayFormToken('TP_ALI_1', expParam, sigParam), true);
    assert.equal(verifyAlipayPayFormToken('TP_OTHER', expParam, sigParam), false);
    assert.equal(verifyAlipayPayFormToken('TP_ALI_1', expParam, 'deadbeef'), false);
    assert.equal(verifyAlipayPayFormToken('TP_ALI_1', String(Date.now() - 1000), sigParam), false);

    // 4. Route-level unsigned POST form returns plain text 'fail'
    const badRouteRes = await notifyPost(new Request('http://127.0.0.1/api/alipay/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'notify_id=n0&app_id=2021000000000001&out_trade_no=TP_ALI_1&total_amount=19.90&trade_status=TRADE_SUCCESS&sign=BAD',
    }));
    assert.equal(await badRouteRes.text(), 'fail');

    // 5. processAlipayNotification validation & idempotency
    const badSig = processAlipayNotification({
      notify_id: 'n1',
      app_id: '2021000000000001',
      out_trade_no: 'TP_ALI_1',
      total_amount: '19.90',
      seller_id: '2088100000000001',
      trade_status: 'TRADE_SUCCESS',
      sign: 'WRONG',
    }, { config: cfg, client: mockClient });
    assert.equal(badSig.responseText, 'fail');
    assert.equal(badSig.reason, 'invalid_signature');

    const badAmount = processAlipayNotification({
      notify_id: 'n2',
      app_id: '2021000000000001',
      out_trade_no: 'TP_ALI_1',
      total_amount: '0.01',
      seller_id: '2088100000000001',
      trade_status: 'TRADE_SUCCESS',
      sign: 'VALID_SIG',
    }, { config: cfg, client: mockClient });
    assert.equal(badAmount.responseText, 'fail');
    assert.equal(badAmount.reason, 'amount_mismatch');

    const badSeller = processAlipayNotification({
      notify_id: 'n3',
      app_id: '2021000000000001',
      out_trade_no: 'TP_ALI_1',
      total_amount: '19.90',
      seller_id: '2088999999999999',
      trade_status: 'TRADE_SUCCESS',
      sign: 'VALID_SIG',
    }, { config: cfg, client: mockClient });
    assert.equal(badSeller.responseText, 'fail');
    assert.equal(badSeller.reason, 'seller_mismatch');

    // Refund notification must NOT mark order paid
    const refundEvent = processAlipayNotification({
      notify_id: 'n4',
      app_id: '2021000000000001',
      out_trade_no: 'TP_ALI_1',
      total_amount: '19.90',
      seller_id: '2088100000000001',
      trade_status: 'TRADE_SUCCESS',
      refund_fee: '5.00',
      gmt_refund: '2026-12-07 02:00:00',
      out_biz_no: 'RF_BIZ_1',
      sign: 'VALID_SIG',
    }, { config: cfg, client: mockClient });
    assert.equal(refundEvent.responseText, 'success');
    assert.equal(getBillingOrderByOutTradeNo('TP_ALI_1').status, 'pending');

    // Valid payment notification fulfills order & duplicate replay stays idempotent
    const paidNotify = processAlipayNotification({
      notify_id: 'n5',
      app_id: '2021000000000001',
      out_trade_no: 'TP_ALI_1',
      trade_no: '2026120722001400000001',
      total_amount: '19.90',
      seller_id: '2088100000000001',
      trade_status: 'TRADE_SUCCESS',
      sign: 'VALID_SIG',
    }, { config: cfg, client: mockClient });
    assert.equal(paidNotify.responseText, 'success');
    assert.equal(paidNotify.fulfilled, true);
    assert.equal(getBillingOrderByOutTradeNo('TP_ALI_1').status, 'paid');

    const replayNotify = processAlipayNotification({
      notify_id: 'n5',
      app_id: '2021000000000001',
      out_trade_no: 'TP_ALI_1',
      trade_no: '2026120722001400000001',
      total_amount: '19.90',
      seller_id: '2088100000000001',
      trade_status: 'TRADE_SUCCESS',
      sign: 'VALID_SIG',
    }, { config: cfg, client: mockClient });
    assert.equal(replayNotify.responseText, 'success');
    assert.equal(replayNotify.fulfilled, false);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM entitlement_ledger WHERE source_id = ?').get('ord-ali-1').c, 1);

    // 6. Query status mapping (WAIT_BUYER_PAY, TRADE_CLOSED, error -> unknown)
    const waitRes = await queryAlipayTrade({ outTradeNo: 'TP_WAIT' }, {
      pageExec: () => '',
      checkNotifySignV2: () => false,
      async exec() {
        return { code: '10000', trade_status: 'WAIT_BUYER_PAY', out_trade_no: 'TP_WAIT' };
      },
    });
    assert.equal(waitRes.status, 'pending');

    const unknownRes = await queryAlipayTrade({ outTradeNo: 'TP_MISSING' }, {
      pageExec: () => '',
      checkNotifySignV2: () => false,
      async exec() {
        throw new Error('network timeout');
      },
    });
    assert.equal(unknownRes.status, 'unknown');

    // Sync query closes TRADE_CLOSED order cleanly
    db.prepare(`
      INSERT INTO billing_orders (
        id, out_trade_no, user_id, sku_code, title, amount_fen, provider, status,
        grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
    `).run('ord-ali-2', 'TP_ALI_2', 'ali-u1', 'pass_7d', '7 天冲刺卡', 990, 'alipay_web', 7, 0, 'pro', now + 600_000, now, now);

    await syncAlipayOrderStatus('TP_ALI_2', {
      client: {
        pageExec: () => '',
        checkNotifySignV2: () => false,
        async exec() {
          return { code: '10000', trade_status: 'TRADE_CLOSED', out_trade_no: 'TP_ALI_2' };
        },
      },
    });
    assert.equal(getBillingOrderByOutTradeNo('TP_ALI_2').status, 'expired');

    // 7. Cumulative refund guard & fund_change=N pending -> refund query confirmation
    const refundClient = {
      pageExec: () => '',
      checkNotifySignV2: () => false,
      async exec(method) {
        if (method === 'alipay.trade.refund') {
          return { code: '10000', fund_change: 'N', trade_no: '2026120722001400000001' };
        }
        if (method === 'alipay.trade.fastpay.refund.query') {
          return { code: '10000', refund_status: 'REFUND_SUCCESS', refund_amount: '10.00' };
        }
        return { code: '10000' };
      },
    };

    const rf1 = await refundAlipayTrade({
      outTradeNo: 'TP_ALI_1',
      refundAmountFen: 1000,
      outRequestNo: 'RF_1',
    }, refundClient);
    assert.equal(rf1.ok, true);
    assert.equal(rf1.status, 'pending');

    await assert.rejects(
      () => refundAlipayTrade({ outTradeNo: 'TP_ALI_1', refundAmountFen: 1200, outRequestNo: 'RF_2' }, refundClient),
      /累计退款金额超过原订单实付金额/,
    );
    await assert.rejects(
      () => refundAlipayTrade({ outTradeNo: 'TP_ALI_1', refundAmountFen: 500, outRequestNo: 'RF_1' }, refundClient),
      /重试退款必须复用原退款单号和原退款金额/,
    );

    const rfQuery = await queryAlipayRefund({ outTradeNo: 'TP_ALI_1', outRequestNo: 'RF_1' }, refundClient);
    assert.equal(rfQuery.succeeded, true);
    assert.equal(
      db.prepare('SELECT status FROM alipay_refunds WHERE out_request_no = ?').get('RF_1').status,
      'succeeded',
    );
  } finally {
    process.chdir(prevCwd);
    if (prevSandboxPath === undefined) delete process.env.ALIPAY_SANDBOX_CONFIG_PATH;
    else process.env.ALIPAY_SANDBOX_CONFIG_PATH = prevSandboxPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
