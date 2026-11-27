const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Transaction dates are ISO strings with the WAT offset (+01:00), so the wall
 * clock time a Lagos user expects is already in the string. Reading it directly
 * avoids depending on the phone's time zone.
 */
function parts(iso: string) {
  const year = iso.slice(0, 4);
  const month = MONTHS[Number(iso.slice(5, 7)) - 1] ?? '';
  const day = String(Number(iso.slice(8, 10)));
  const time = iso.slice(11, 16);
  return { year, month, day, time };
}

/** "2026-10-04T13:22:00+01:00" -> "4 Oct, 13:22" */
export function formatWatDateTime(iso: string): string {
  const { month, day, time } = parts(iso);
  return `${day} ${month.slice(0, 3)}, ${time}`;
}

/** "2026-10-04T13:22:00+01:00" -> "October 2026" */
export function formatMonthHeading(iso: string): string {
  const { month, year } = parts(iso);
  return `${month} ${year}`;
}
