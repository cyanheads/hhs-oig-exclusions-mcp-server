/** Convert validated source calendar components without Date's rollover behavior. */
export function calendarDate(year: string, month: string, day: string): string | undefined {
  const value = `${year}-${month}-${day}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || year === '0000') return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value) return value;
  return undefined;
}

/** Final day of the action month preceding a validated monthly publication date. */
export function actionsThroughDate(releaseDate: string): string {
  const start = new Date(`${releaseDate.slice(0, 7)}-01T00:00:00Z`);
  start.setUTCDate(0);
  return start.toISOString().slice(0, 10);
}
