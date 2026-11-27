/**
 * Formats integer kobo as naira, e.g. 1250000 -> "₦12,500.00".
 *
 * Hand-rolled instead of Intl.NumberFormat('en-NG', { currency: 'NGN' }) so the
 * output is identical on every Hermes build (some render "NGN" instead of "₦"),
 * and so the maths stays in integers.
 */
export function formatNaira(amountKobo: number): string {
  const sign = amountKobo < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(amountKobo));
  const naira = Math.floor(abs / 100);
  const kobo = abs % 100;
  const grouped = String(naira).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}₦${grouped}.${String(kobo).padStart(2, '0')}`;
}
