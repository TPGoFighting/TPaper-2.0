import { Navbar } from '../../../../components/Navbar';
import { AlipayReturnClient } from './ReturnClient';

function pickParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
  return '';
}

export default async function AlipayReturnPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const outTradeNo = pickParam(params.out_trade_no) || pickParam(params.outTradeNo);
  const tradeNo = pickParam(params.trade_no) || pickParam(params.tradeNo);

  return (
    <div className="min-h-screen bg-slate-50 text-ink">
      <Navbar />
      <AlipayReturnClient outTradeNo={outTradeNo} tradeNo={tradeNo} />
    </div>
  );
}
