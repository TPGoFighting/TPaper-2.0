const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const weekdayFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'short' });
const dayMs = 86_400_000;

export function shanghaiDate(now = new Date()): string {
  return dateFormatter.format(now);
}

export function summarizeCheckins(dates: readonly string[], todayDate: string) {
  const today = Date.parse(todayDate);
  const checkedDates = new Set(dates.filter((date) => date <= todayDate));
  const checkedInToday = checkedDates.has(todayDate);
  let previousDay = -Infinity;
  let streak = 0;
  let longestStreak = 0;

  for (const date of [...checkedDates].sort()) {
    const day = Date.parse(date);
    streak = day - previousDay === dayMs ? streak + 1 : 1;
    longestStreak = Math.max(longestStreak, streak);
    previousDay = day;
  }

  const weekHistory = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today - (6 - index) * dayMs);
    const date = day.toISOString().slice(0, 10);
    return { date, label: weekdayFormatter.format(day), checked: checkedDates.has(date) };
  });

  return {
    streak: today - previousDay <= dayMs ? streak : 0,
    longestStreak,
    checkedInToday,
    todayDate,
    weekHistory,
  };
}
