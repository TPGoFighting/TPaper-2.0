import { NextResponse } from 'next/server';
import { getBillingConfig, getPlatformConfig } from '@/lib/admin';

export const dynamic = 'force-dynamic';

export async function GET() {
  const platform = getPlatformConfig();
  const billing = getBillingConfig();
  return NextResponse.json({
    maintenanceMode: platform.maintenanceMode,
    maintenanceMessage: platform.maintenanceMessage,
    announcement: platform.announcement,
    registrationEnabled: platform.registrationEnabled,
    mode: billing.mode,
    notice: billing.notice,
  });
}
