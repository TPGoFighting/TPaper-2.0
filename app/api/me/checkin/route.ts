import { NextResponse } from 'next/server';
import { auth } from '../../../../lib/auth';
import { shanghaiDate, summarizeCheckins } from '../../../../lib/checkin';
import { db } from '../../../../lib/db';

async function handleCheckin(req: Request, record: boolean) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const now = new Date();
  const todayDate = shanghaiDate(now);
  if (record) {
    const body = await req.json().catch(() => null);
    const date = body?.date;
    let checkinDate = todayDate;
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      // Use UTC timestamps for calendar-day arithmetic on the Shanghai date strings.
      const day = Date.parse(date);
      const today = Date.parse(todayDate);
      if (day <= today && day >= today - 30 * 86_400_000 && new Date(day).toISOString().slice(0, 10) === date) {
        checkinDate = date;
      }
    }

    db.prepare('INSERT OR IGNORE INTO daily_checkins (user_id, checkin_date, created_at) VALUES (?, ?, ?)')
      .run(session.user.id, checkinDate, now.getTime());
  }

  const dates = db.prepare<[string], { checkin_date: string }>(
    'SELECT checkin_date FROM daily_checkins WHERE user_id = ?',
  ).all(session.user.id).map((row) => row.checkin_date);
  return NextResponse.json({ success: true, dates, checkin: summarizeCheckins(dates, todayDate) });
}

export function GET(req: Request) {
  return handleCheckin(req, false);
}

export function POST(req: Request) {
  return handleCheckin(req, true);
}
