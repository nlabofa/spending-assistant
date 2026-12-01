/**
 * Checks evals/questions.json and prints a summary of it.
 *
 *   pnpm validate:questions
 *
 * The question bank is edited by hand and will keep growing, so its shape is
 * checked the same way the fixtures are: a Zod schema, plus rules a schema
 * cannot express (unique ids, a known category, a tool name that exists).
 *
 * This script does NOT ask the model anything. It only checks the file. Running
 * the questions against the model and scoring the answers is M5 (promptfoo).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const BANK_PATH = fileURLToPath(
  new URL("../../evals/questions.json", import.meta.url),
);

/** Every tool name that has ever been callable, so old entries stay valid. */
const KNOWN_TOOLS = [
  "query_transactions",
  "get_balance",
  "get_upcoming_bills",
  "check_affordability",
];

const QuestionSchema = z.strictObject({
  id: z.string().regex(/^q\d{3}$/),
  category: z.string().min(1),
  question: z.string().min(1),
  after: z.array(z.string().min(1)).min(1).optional(),
  expect: z.strictObject({
    behaviour: z.enum(["answer", "decline", "ask_for_detail", "no_data"]),
    tools: z.array(z.string()).min(1).optional(),
    args: z.record(z.string(), z.unknown()).optional(),
    answerIncludes: z.array(z.string().min(1)).min(1).optional(),
    answerExcludes: z.array(z.string().min(1)).min(1).optional(),
  }),
  dateSensitive: z.literal(true).optional(),
  status: z.enum(["pass", "flagged", "not_run"]),
  origin: z.enum(["phone", "run", "proposed"]),
  finding: z
    .string()
    .regex(/^F\d+$/)
    .optional(),
  note: z.string().min(1).optional(),
});

const BankSchema = z.strictObject({
  about: z.string(),
  resultsAsOf: z.iso.date(),
  model: z.string(),
  today: z.iso.date(),
  todayNote: z.string(),
  data: z.strictObject({
    transactions: z.string(),
    account: z.string(),
    from: z.iso.date(),
    to: z.iso.date(),
  }),
  fields: z.record(z.string(), z.string()),
  categories: z.record(z.string(), z.string()),
  questions: z.array(QuestionSchema).min(1),
});

const parsed = BankSchema.safeParse(
  JSON.parse(readFileSync(BANK_PATH, "utf8")),
);
const problems: string[] = [];

if (!parsed.success) {
  for (const issue of parsed.error.issues)
    problems.push(`${issue.path.join(".")}: ${issue.message}`);
} else {
  const bank = parsed.data;
  const ids = new Set<string>();

  for (const entry of bank.questions) {
    if (ids.has(entry.id)) problems.push(`duplicate id ${entry.id}`);
    ids.add(entry.id);

    if (!(entry.category in bank.categories)) {
      problems.push(
        `${entry.id}: category "${entry.category}" is not in the categories list`,
      );
    }
    for (const tool of entry.expect.tools ?? []) {
      if (!KNOWN_TOOLS.includes(tool))
        problems.push(`${entry.id}: unknown tool "${tool}"`);
    }
    // A flag without a reason is useless a month later.
    if (entry.status === "flagged" && entry.note === undefined) {
      problems.push(
        `${entry.id}: a flagged question needs a note saying what was wrong`,
      );
    }
    // A proposed question has, by definition, never been run.
    if (entry.origin === "proposed" && entry.status !== "not_run") {
      problems.push(
        `${entry.id}: origin "proposed" must have status "not_run"; change the origin to "run" once it has been asked`,
      );
    }
  }

  if (problems.length === 0) {
    console.log(
      `questions OK: ${bank.questions.length} questions, results as of ${bank.resultsAsOf} (${bank.model})\n`,
    );
    console.log(`${"category".padEnd(16)} total  pass  flagged  not run`);
    for (const category of Object.keys(bank.categories)) {
      const entries = bank.questions.filter(
        (entry) => entry.category === category,
      );
      const count = (status: string) =>
        String(entries.filter((entry) => entry.status === status).length);
      console.log(
        `${category.padEnd(16)} ${String(entries.length).padStart(5)} ${count("pass").padStart(5)} ${count("flagged").padStart(8)} ${count("not_run").padStart(8)}`,
      );
    }

    const flagged = bank.questions.filter(
      (entry) => entry.status === "flagged",
    );
    if (flagged.length > 0) {
      console.log("\nflagged:");
      for (const entry of flagged)
        console.log(`  ${entry.id}  ${entry.question}`);
    }
  }
}

if (problems.length > 0) {
  console.error(`questions INVALID (${BANK_PATH}):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
