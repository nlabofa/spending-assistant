import { z } from 'zod';

/**
 * The fixed category list. The model (M2) must pick one of these, and the
 * tools (M3) sum by them, so this is the single source of truth.
 */
export const CATEGORIES = [
  'food_dining', // restaurants, fast food, food delivery
  'groceries', // supermarkets, markets
  'transport', // Bolt, Uber, fuel, BRT
  'airtime_data', // MTN, Airtel, Glo, 9mobile
  'utilities', // electricity tokens (IKEDC/EKEDC), water, internet
  'subscriptions', // DSTV/GOtv, Netflix, Spotify, ChatGPT, Apple
  'shopping', // Jumia, Konga, fashion, electronics
  'health', // pharmacy, hospital, HMO
  'education', // courses, school fees
  'rent_housing', // rent, estate dues
  'transfers_out', // P2P transfers to people
  'income', // salary, transfers in, refunds
  'fees_charges', // bank charges, stamp duty, SMS alerts
  'other',
] as const;

export const CategorySchema = z.enum(CATEGORIES);
export type Category = z.infer<typeof CategorySchema>;

/** Human-readable labels for the UI. */
export const CATEGORY_LABELS: Record<Category, string> = {
  food_dining: 'Food & dining',
  groceries: 'Groceries',
  transport: 'Transport',
  airtime_data: 'Airtime & data',
  utilities: 'Utilities',
  subscriptions: 'Subscriptions',
  shopping: 'Shopping',
  health: 'Health',
  education: 'Education',
  rent_housing: 'Rent & housing',
  transfers_out: 'Transfers out',
  income: 'Income',
  fees_charges: 'Fees & charges',
  other: 'Other',
};
