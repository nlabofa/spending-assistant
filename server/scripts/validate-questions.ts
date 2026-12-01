/**
 * Checks evals/questions.json and prints a summary of it.
 *
 *   pnpm validate:questions   check the JSON, then bring questions.md up to date
 *   pnpm questions:md         the same command under a second name
 *   tsx scripts/validate-questions.ts --check
 *                             check only; fail if questions.md is out of date
 *
 * Two files, one source. evals/questions.json is what gets edited and what
 * M5's eval tool will read. evals/questions.md is the same bank as tables, for
 * a person to read. The .md is GENERATED here and never edited by hand: two
 * hand-kept copies of 76 questions would disagree within a week. Every
 * run of the check rewrites the .md when the JSON has changed, so there is no
 * second step to forget. `--check` writes nothing and fails on a difference;
 * it is for an automated run (CI), where a check must not change files.
 *
 * The question bank is edited by hand and will keep growing, so its shape is
 * checked the same way the fixtures are: a Zod schema, plus rules a schema
 * cannot express (unique ids, a known category, a tool name that exists).
 *
 * This script does NOT ask the model anything. It only checks the file. Running
 * the questions against the model and scoring the answers is M5 (promptfoo).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const READABLE_PATH = fileURLToPath(
  new URL("../../evals/questions.md", import.meta.url),
);
const CHECK_ONLY = process.argv.includes("--check");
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
    // For a question with more than one fair reading: the answer must contain
    // every string of AT LEAST ONE of these lists. Each list is one reading.
    answerIncludesOneOf: z.array(z.array(z.string().min(1)).min(1)).min(2).optional(),
    answerExcludes: z.array(z.string().min(1)).min(1).optional(),
    // Text that the period line the APP shows under the answer must contain.
    // The app takes that line from the tool result (the server's words), so
    // this checks what the user sees without depending on how the model
    // worded its sentence.
    periodShown: z.string().min(1).optional(),
  }),
  dateSensitive: z.literal(true).optional(),
  status: z.enum(["pass", "flagged", "not_run"]),
  origin: z.enum(["phone", "run", "proposed"]),
  // The model's answer, word for word, from the most recent real run. Recorded
  // so the .md can show "expected" next to "what it actually said".
  lastAnswer: z.string().min(1).optional(),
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

type Bank = z.infer<typeof BankSchema>;
type Question = z.infer<typeof QuestionSchema>;

const STATUS_LABEL = { pass: "✅ pass", flagged: "⚠️ flagged", not_run: "⏳ not run" } as const;
const ORIGIN_LABEL = {
  phone: "typed on the phone",
  run: "run during a build",
  proposed: "proposed, never run",
} as const;

/** A table cell cannot contain a bar or a line break. */
const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const quoted = (items: string[]) => items.map((item) => `"${item}"`).join(", ");

/**
 * `expect` as one sentence. This is the "expected answer" column: what the
 * assistant should do, then the text its answer must and must not contain.
 * The tool and arguments are left to the JSON; they matter to a script, not
 * to someone reading down a list.
 */
function expectedSentence(entry: Question): string {
  const { behaviour, tools, answerIncludes, answerIncludesOneOf, answerExcludes, periodShown } = entry.expect;
  const parts: string[] = [];

  if (behaviour === "answer") {
    parts.push(answerIncludes ? `Answers with ${quoted(answerIncludes)}` : "Answers");
  }
  if (behaviour === "decline") parts.push("Declines: says it cannot help with that");
  if (behaviour === "ask_for_detail") {
    parts.push(
      answerIncludes ? `Asks for the missing detail (${quoted(answerIncludes)})` : "Asks for the missing detail",
    );
  }
  if (behaviour === "no_data") {
    parts.push(
      answerIncludes
        ? `Says it has no data for that period; mentions ${quoted(answerIncludes)}`
        : "Says it has no data for that",
    );
  }
  if (answerIncludesOneOf) parts.push(`Either reading is accepted: ${answerIncludesOneOf.map(quoted).join(", or ")}`);
  if (answerExcludes) parts.push(`Must not say ${quoted(answerExcludes)}`);
  if (periodShown) parts.push(`The period line the app shows under the answer contains "${periodShown}"`);
  // Only worth a mention when the answer text cannot show it.
  // A "no data" answer is right with or without a lookup: the prompt states
  // the data range, so the model may know without calling anything.
  if ((behaviour === "decline" || behaviour === "ask_for_detail") && tools === undefined) parts.push("No tool call");

  return `${parts.join(". ")}.`;
}

/** The whole bank as Markdown: a summary, then one table per category. */
function renderReadable(bank: Bank): string {
  const total = (status: Question["status"]) => bank.questions.filter((entry) => entry.status === status).length;
  const lines: string[] = [
    "# Question bank",
    "",
    "> Generated from [`questions.json`](questions.json) by `pnpm questions:md`. Do not edit this file: edit the JSON and run the command again.",
    "",
    `${bank.questions.length} questions: ${total("pass")} pass, ${total("flagged")} flagged, ${total("not_run")} not run. Results as of ${bank.resultsAsOf}, model \`${bank.model}\`.`,
    "",
    "- **Expected** is what a correct reply does and the text it must contain. The amounts were computed from the fixtures in code.",
    "- **Model said** appears under a table once a real answer has been recorded for a question.",
    `- 📅 marks a question whose expected answer assumes today is ${bank.today} (payday, "last month").`,
    "- The tool and arguments each question should produce are in the JSON, not here.",
    "",
    "| Category | What it covers | Total | ✅ | ⚠️ | ⏳ |",
    "|---|---|---|---|---|---|",
  ];

  const inCategory = (category: string) => bank.questions.filter((entry) => entry.category === category);
  for (const [category, description] of Object.entries(bank.categories)) {
    const entries = inCategory(category);
    const count = (status: Question["status"]) => entries.filter((entry) => entry.status === status).length;
    lines.push(
      `| [${category}](#${category}) | ${cell(description)} | ${entries.length} | ${count("pass")} | ${count("flagged")} | ${count("not_run")} |`,
    );
  }

  for (const [category, description] of Object.entries(bank.categories)) {
    const entries = inCategory(category);
    lines.push("", `## ${category}`, "", description, "", "| # | Question | Expected | Status |", "|---|---|---|---|");

    for (const entry of entries) {
      // A follow-up means nothing without the messages before it.
      const context = entry.after
        ? `<br>*after: ${entry.after.map((message) => `"${cell(message)}"`).join(" → ")}*`
        : "";
      const date = entry.dateSensitive ? " 📅" : "";
      lines.push(
        `| ${entry.id} | ${cell(entry.question)}${date}${context} | ${cell(expectedSentence(entry))} | ${STATUS_LABEL[entry.status]} |`,
      );
    }

    // Notes and recorded answers go under the table: in a cell they would
    // make every row several lines tall.
    const detailed = entries.filter((entry) => entry.note !== undefined || entry.lastAnswer !== undefined);
    if (detailed.length > 0) lines.push("");
    for (const entry of detailed) {
      const finding = entry.finding ? ` ([${entry.finding}](../docs/findings.md))` : "";
      lines.push(`- **${entry.id}** (${ORIGIN_LABEL[entry.origin]})${finding}${entry.note ? `: ${entry.note}` : ""}`);
      if (entry.lastAnswer) lines.push(`  - Model said: "${entry.lastAnswer.replaceAll("\n", " ")}"`);
    }
  }

  return `${lines.join("\n")}\n`;
}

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

  // The readable copy. Rewritten whenever it differs from the JSON, unless
  // --check was passed, in which case a difference is a failure.
  if (problems.length === 0) {
    const readable = renderReadable(bank);
    const current = existsSync(READABLE_PATH) ? readFileSync(READABLE_PATH, "utf8") : undefined;
    if (current === readable) {
      console.log("questions.md is up to date");
    } else if (CHECK_ONLY) {
      problems.push("evals/questions.md is out of date with questions.json; run `pnpm validate:questions`");
    } else {
      writeFileSync(READABLE_PATH, readable);
      console.log("questions.md rewritten from questions.json");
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
