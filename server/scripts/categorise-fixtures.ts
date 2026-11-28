/**
 * Runs the categoriser over every fixture and compares it with the hand labels.
 *
 *   pnpm categorise:fixtures
 *
 * This is a first, manual eval: the fixture's `category` is the expected answer
 * ("ground truth") and the agreement % is the score. M5 replaces this table
 * with promptfoo, but the idea stays the same.
 *
 * Needs OPENAI_API_KEY in the repo-root .env. Makes one model call per fixture.
 */
import { CategoriseInputSchema, type Category } from '@spending-assistant/shared';

import {
  CATEGORISE_CONCURRENCY,
  CategoriseError,
  categoriseTransaction,
  mapWithConcurrency,
} from '../src/ai/categorise';
import { getModel, MODEL_ID } from '../src/ai/model';
import { loadTransactions } from '../src/data/transactions';

const model = getModel();
if (model === null) {
  console.error('OPENAI_API_KEY is not set. Add it to the repo-root .env, then run again.');
  process.exit(1);
}

const transactions = loadTransactions();

type Row = {
  id: string;
  narration: string;
  labelled: Category | null;
  predicted: Category | null; // null when the call failed
  merchant: string | null;
  confidence: number | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
};

const rows = await mapWithConcurrency(
  transactions,
  CATEGORISE_CONCURRENCY,
  async (transaction): Promise<Row> => {
    const base = {
      id: transaction.id,
      narration: transaction.narration,
      labelled: transaction.category,
    };
    try {
      // Same parsing as the endpoint: this strips the label before the model call.
      const input = CategoriseInputSchema.parse(transaction);
      const { categorisation, usage } = await categoriseTransaction(model, input);
      return {
        ...base,
        predicted: categorisation.category,
        merchant: categorisation.merchant,
        confidence: categorisation.confidence,
        error: null,
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
      };
    } catch (error) {
      // One failed fixture should not hide the results of the other 31.
      const message = error instanceof CategoriseError ? error.code : String(error);
      return {
        ...base,
        predicted: null,
        merchant: null,
        confidence: null,
        error: message,
        inputTokens: 0,
        outputTokens: 0,
      };
    }
  },
);

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

console.table(
  rows.map((row) => ({
    id: row.id,
    narration: truncate(row.narration, 44),
    labelled: row.labelled ?? '(none)',
    predicted: row.predicted ?? `ERROR: ${row.error}`,
    match: row.predicted === null ? '!' : row.predicted === row.labelled ? '✓' : '✗',
    merchant: row.merchant ?? '-',
    confidence: row.confidence === null ? '-' : row.confidence.toFixed(2),
  })),
);

// Only fixtures with a label can be scored. A failed call counts as a miss.
const scored = rows.filter((row) => row.labelled !== null);
const agreed = scored.filter((row) => row.predicted === row.labelled).length;
const failed = rows.filter((row) => row.predicted === null).length;
const percent = scored.length === 0 ? 0 : (agreed / scored.length) * 100;
const inputTokens = rows.reduce((sum, row) => sum + row.inputTokens, 0);
const outputTokens = rows.reduce((sum, row) => sum + row.outputTokens, 0);

console.log(`model: ${MODEL_ID}, temperature 0`);
console.log(`agreement with labels: ${agreed}/${scored.length} (${percent.toFixed(1)}%)`);
console.log(`failed calls: ${failed}`);
console.log(`tokens: ${inputTokens} in, ${outputTokens} out`);

const misses = scored.filter((row) => row.predicted !== null && row.predicted !== row.labelled);
if (misses.length > 0) {
  // A disagreement is not always the model's mistake: the label can be the
  // debatable one. Reading these is how prompts and labels get better.
  console.log('\ndisagreements (check whether the model or the label is wrong):');
  for (const row of misses) {
    console.log(`  ${row.id}  labelled ${row.labelled}, predicted ${row.predicted}  "${row.narration}"`);
  }
}

// Non-zero exit only when calls failed. Low agreement is a finding, not a failure.
process.exit(failed > 0 ? 1 : 0);
