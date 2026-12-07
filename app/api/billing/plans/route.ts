import { NextResponse } from 'next/server';
import { getBillingConfig } from '../../../../lib/admin';
import { isAlipayConfigured } from '../../../../lib/alipay';
import { fetchGatewayProviders, getBillingSkus, isTpPayConfigured } from '../../../../lib/billing';

export async function GET() {
  const cfg = getBillingConfig();
  const gatewayProviders = isTpPayConfigured()
    ? await fetchGatewayProviders()
    : { douyin: false, wechat_manual: false, alipay_manual: false };

  return NextResponse.json(
    {
      success: true,
      billingMode: cfg.mode,
      notice: cfg.notice,
      freeDailyUploadLimit: cfg.freeDailyUploadLimit,
      freeDailyMockLimit: cfg.freeDailyMockLimit,
      skus: getBillingSkus(),
      providers: {
        ...gatewayProviders,
        alipay_web: isAlipayConfigured(),
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
