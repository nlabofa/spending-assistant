/**
 * Tests for the tool loop, using a scripted mock model. Run with `pnpm test`.
 *
 * The mock returns replies we write by hand, in order, so these tests need no
 * API key and are deterministic. They check OUR code's behaviour around the
 * model (the loop, the allowlist, the step limit), not whether a real model
 * picks good arguments. That second question is what evals answer in M5.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatStep } from '@spending-assistant/shared';

import { loadAccount } from '../data/account';
import { loadTransactions } from '../data/transactions';
import {
  answerQuestion,
  buildChatInstructions,
  formatChatStep,
  isLastAllowedStep,
  LAST_STEP_NOTE,
  LAST_STEP_NOTICE,
  MAX_STEPS,
  monthRange,
  NO_ANSWER_FALLBACK,
  PROMPT_CACHE_KEY,
  relativeRanges,
} from './chat';
import { scriptedModel, textReply, toolCallReply } from './mock-model';

const transactions = loadTransactions();
const account = loadAccount();
const now = new Date('2026-11-29T10:00:00Z');

// The arguments a model sends for "food in October". Strict mode means every
// field is present; the filters that do not apply are null.
const foodInOctober = {
  direction: null,
  from: '2026-10-01',
  to: '2026-10-31',
  category: 'food_dining',
  merchant: null,
  minAmountNaira: null,
  groupBy: null,
  measure: 'sum',
  order: null,
  limit: null,
};

test('two steps: the model calls the tool, then answers from its result', async () => {
  const { model, requests } = scriptedModel([
    toolCallReply('query_transactions', foodInOctober),
    textReply('You spent ₦18,500.00 on food in October.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'food in Oct?', now });

  assert.equal(outcome.answer, 'You spent ₦18,500.00 on food in October.');
  assert.equal(outcome.stepCount, 2);
  assert.equal(outcome.hitStepLimit, false);

  // Our code ran the tool, and the number is the one from the fixtures.
  assert.equal(outcome.toolCalls.length, 1);
  assert.deepEqual(outcome.toolCalls[0]?.input, foodInOctober);
  assert.equal(
    (outcome.toolCalls[0]?.output as { overall: { totalKobo: number } }).overall.totalKobo,
    1_850_000,
  );

  // The second request carries the whole conversation so far: the model is
  // stateless, so the tool call and its result have to be sent back to it.
  assert.deepEqual(
    requests[1]?.prompt.map((message) => message.role),
    ['system', 'user', 'assistant', 'tool'],
  );
});

test('every request of the loop carries the same prompt cache key', async () => {
  // Without a key the provider served none of our prompt from its cache (see PROMPT_CACHE_KEY).
  const call = toolCallReply('query_transactions', foodInOctober);
  const { model, requests } = scriptedModel([call, call, call, call, textReply('From what I found: ₦18,500.00.')]);

  await answerQuestion({ model, transactions, account, question: 'q', now });

  // All five steps, the answer-only last one included: one changed key would send that step elsewhere.
  assert.equal(requests.length, 5);
  for (const request of requests) {
    assert.equal(request.providerOptions?.openai?.promptCacheKey, PROMPT_CACHE_KEY);
  }
});

test('only allowlisted tools are described to the model', async () => {
  const { model, requests } = scriptedModel([textReply('ok')]);
  await answerQuestion({ model, transactions, account, question: 'hello', now });

  assert.deepEqual(
    requests[0]?.tools?.map((tool) => tool.name),
    // get_spending is still defined in createTools() but is not on the allowlist,
    // so it is not in this list: the model is never told it exists.
    ['query_transactions', 'get_balance', 'get_upcoming_bills', 'check_affordability'],
  );
});

test('a tool name that is not on the allowlist is refused, not run', async () => {
  // What a prompt injection in a memo might try to trigger.
  const { model } = scriptedModel([
    toolCallReply('delete_account', {}),
    textReply('I cannot do that.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  const call = outcome.toolCalls[0];
  assert.equal(call?.toolName, 'delete_account');
  assert.equal(call?.output, null); // nothing ran
  assert.match(call?.error ?? '', /unavailable tool/);
});

test('arguments that fail the schema never reach our function', async () => {
  const { model } = scriptedModel([
    toolCallReply('query_transactions', { ...foodInOctober, category: 'food', from: 'October', to: 'soon' }),
    textReply('Let me try again.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  assert.equal(outcome.toolCalls[0]?.output, null);
  assert.match(outcome.toolCalls[0]?.error ?? '', /Invalid input/);
});

test('a model that never stops calling tools is cut off at MAX_STEPS', async () => {
  // The same tool call forever: the mock repeats its last reply. A real
  // provider cannot call a tool on the last step (tools are switched off for
  // it); the mock ignores that, which makes it the worst case.
  const { model, requests } = scriptedModel([toolCallReply('query_transactions', foodInOctober)]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  assert.equal(requests.length, MAX_STEPS); // no sixth request was made
  // Four tool rounds ran. The fifth reply was refused, so it is not a step.
  assert.equal(outcome.stepCount, MAX_STEPS - 1);
  assert.equal(outcome.toolCalls.length, MAX_STEPS - 1);
  assert.equal(outcome.hitStepLimit, true);
  assert.equal(outcome.answer, NO_ANSWER_FALLBACK);
});

test('the last allowed step is answer-only: tools are switched off and the model is told so', async () => {
  // Four rounds of tool calls, then the model answers on the fifth request.
  const call = toolCallReply('query_transactions', foodInOctober);
  const { model, requests } = scriptedModel([call, call, call, call, textReply('From what I found: ₦18,500.00.')]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  // Requests 1 to 4 may call tools; request 5 may not.
  assert.deepEqual(
    requests.map((request) => request.toolChoice?.type),
    ['auto', 'auto', 'auto', 'auto', 'none'],
  );
  // The note is in the instructions of the last request only.
  const instructionsOf = (index: number) => JSON.stringify(requests[index]?.prompt.filter((m) => m.role === 'system'));
  assert.ok(instructionsOf(MAX_STEPS - 1).includes(LAST_STEP_NOTE));
  assert.ok(!instructionsOf(MAX_STEPS - 2).includes(LAST_STEP_NOTE));
  // The rest of the prompt is still there: the note is added, not swapped in.
  assert.match(instructionsOf(MAX_STEPS - 1), /Every amount in your answer must come from a tool result/);

  // The user gets the model's answer, not the fallback sentence, and the
  // SERVER adds that it may be incomplete. The model is asked to say so too,
  // but on real runs it did not.
  assert.equal(outcome.answer, `From what I found: ₦18,500.00. ${LAST_STEP_NOTICE}`);
  assert.equal(outcome.hitStepLimit, false);
  assert.equal(outcome.stepCount, MAX_STEPS);
});

test('a last step that reports no result is replaced by the server\'s summary of the lookups', async () => {
  // q077: with tools switched off, the model carried on with its plan in words.
  const call = toolCallReply('query_transactions', foodInOctober);
  const { model } = scriptedModel([call, call, call, call, textReply('Now I will check your groceries spending in October.')]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  // Written by code from the tool result (the same lookup four times, reported once), then the notice.
  assert.equal(
    outcome.answer,
    `Here is what I looked up. Food & dining, 1 October 2026 to 31 October 2026: ₦18,500.00 across 3 transactions. ${LAST_STEP_NOTICE}`,
  );
  assert.equal(outcome.lastStepReplaced, true);
});

test('the check applies to the last step only: an earlier answer with no figure is left alone', async () => {
  const { model } = scriptedModel([toolCallReply('query_transactions', foodInOctober), textReply('I do not have that information.')]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  assert.equal(outcome.answer, 'I do not have that information.');
  assert.equal(outcome.lastStepReplaced, false);
});

test('an ordinary two-step question never reaches the answer-only step', async () => {
  const { model, requests } = scriptedModel([toolCallReply('query_transactions', foodInOctober), textReply('₦18,500.00.')]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'food in October?', now });

  assert.deepEqual(requests.map((request) => request.toolChoice?.type), ['auto', 'auto']);
  assert.ok(!JSON.stringify(requests[1]?.prompt).includes(LAST_STEP_NOTE));
  // And an ordinary answer carries no notice.
  assert.equal(outcome.answer, '₦18,500.00.');
});

test('which step is the last one', () => {
  assert.equal(MAX_STEPS, 5);
  // The SDK counts steps from 0.
  assert.equal(isLastAllowedStep(0), false);
  assert.equal(isLastAllowedStep(MAX_STEPS - 2), false);
  assert.equal(isLastAllowedStep(MAX_STEPS - 1), true);
});

test('every step is reported as it finishes, with tool, arguments, result and tokens', async () => {
  const { model } = scriptedModel([
    toolCallReply('query_transactions', foodInOctober),
    textReply('You spent ₦18,500.00 on food in October.'),
  ]);

  const seen: ChatStep[] = [];
  const outcome = await answerQuestion({
    model,
    transactions,
    account,
    question: 'food in Oct?',
    now,
    onStep: (step) => seen.push(step),
  });

  // The callback saw the same steps the outcome returns.
  assert.deepEqual(seen, outcome.steps);
  assert.deepEqual(
    seen.map((step) => [step.step, step.finishReason, step.toolCalls.length]),
    [
      [1, 'tool-calls', 1],
      [2, 'stop', 0],
    ],
  );
  // Per-step tokens come from the mock (10 in / 5 out each); the total is their sum.
  assert.deepEqual(seen[0]?.usage, { inputTokens: 10, cachedInputTokens: 4, outputTokens: 5 });
  // Summed over both steps, the cached count included.
  assert.deepEqual(outcome.usage, { inputTokens: 20, cachedInputTokens: 8, outputTokens: 10 });

  const lines = seen.flatMap(formatChatStep);
  assert.equal(lines[0], 'step 1 (tool-calls) 10 in (4 cached) / 5 out tokens');
  assert.match(lines[1] ?? '', /^ {2}query_transactions\(\{.*"category":"food_dining".*\) -> \{.*"totalFormatted":"₦18,500.00"/);
  assert.equal(lines[2], 'step 2 (stop) 10 in (4 cached) / 5 out tokens');
  assert.match(lines[3] ?? '', /^ {2}text: "You spent/);
});

test('a failed tool call is logged with its error, not a result', async () => {
  const { model } = scriptedModel([toolCallReply('delete_account', {}), textReply('No.')]);
  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  const lines = outcome.steps.flatMap(formatChatStep);
  assert.match(lines[1] ?? '', /delete_account\(\{\}\) -> ERROR .*unavailable tool/);
});

// --- P1: the account tools ---

test('an affordability question: the model passes the price, code returns the verdict', async () => {
  // `now` is 29 Nov 2026, so the next payday is 1 Dec and no bills fall before it.
  const { model } = scriptedModel([
    toolCallReply('check_affordability', { amountNaira: 85_000 }),
    textReply('Yes. You have ₦811,516.00 and would have ₦726,516.00 left.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'Can I buy ₦85k shoes?', now });

  const output = outcome.toolCalls[0]?.output as {
    canAfford: boolean;
    amountFormatted: string;
    nextPayday: string;
    leftAfterPurchaseFormatted: string;
  };
  assert.equal(output.amountFormatted, '₦85,000.00');
  assert.equal(output.canAfford, true);
  assert.equal(output.leftAfterPurchaseFormatted, '₦726,516.00');
  // "Today" came from the server's clock (the `now` above), not from the model.
  assert.equal(output.nextPayday, '2026-12-01');
});

test('a tool with no arguments rejects arguments the model invents', async () => {
  // get_balance takes nothing. A model that adds an argument (here, a date it
  // would like the balance for) gets an error back, not a silently ignored key.
  const { model } = scriptedModel([
    toolCallReply('get_balance', { asOf: '2026-01-01' }),
    textReply('I could not check that.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'balance in January?', now });

  assert.equal(outcome.toolCalls[0]?.output, null);
  assert.notEqual(outcome.toolCalls[0]?.error, null);
});

test('two tools in one question: each call is run and logged in order', async () => {
  const { model } = scriptedModel([
    toolCallReply('get_balance', {}),
    toolCallReply('get_upcoming_bills', {}),
    textReply('You have ₦811,516.00 and no bills before payday.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'balance and bills?', now });

  assert.deepEqual(
    outcome.toolCalls.map((call) => [call.step, call.toolName, call.error]),
    [
      [1, 'get_balance', null],
      [2, 'get_upcoming_bills', null],
    ],
  );
  assert.equal(outcome.stepCount, 3);
  assert.equal(outcome.hitStepLimit, false);
});

test('the model is never sent kobo figures, only the formatted amounts', async () => {
  // Found on a real run: given both shortfallKobo (4467000) and
  // shortfallFormatted ("₦44,670.00"), the model wrote "₦4,467.00".
  const { model, requests } = scriptedModel([
    toolCallReply('check_affordability', { amountNaira: 800_000 }),
    textReply('ok'),
  ]);

  // 2 Dec: the four bills count, so ₦800,000 does not fit.
  const outcome = await answerQuestion({
    model,
    transactions,
    account,
    question: 'q',
    now: new Date('2026-12-02T10:00:00Z'),
  });

  // What the model was sent in the second request: the tool result message.
  const sentToModel = JSON.stringify(requests[1]?.prompt.filter((message) => message.role === 'tool'));
  assert.match(sentToModel, /₦44,670\.00/);
  assert.doesNotMatch(sentToModel, /Kobo/);
  assert.doesNotMatch(sentToModel, /4467000/);

  // Our own code (the step log, the response, the app) still gets the integers.
  assert.equal((outcome.toolCalls[0]?.output as { shortfallKobo: number }).shortfallKobo, 4_467_000);
});

// --- P1 batch 3: the general query replaces get_spending ---

test('get_spending is defined in code but off the allowlist, so a call to it is refused', async () => {
  // The M3 tool still exists in createTools(). A model that remembers it from
  // an earlier turn (or is told about it in a memo) gets an error, not a result.
  const { model } = scriptedModel([
    toolCallReply('get_spending', { category: 'food_dining', from: '2026-10-01', to: '2026-10-31' }),
    textReply('ok'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'q', now });

  assert.equal(outcome.toolCalls[0]?.output, null);
  assert.match(outcome.toolCalls[0]?.error ?? '', /unavailable tool/);
});

test('a "biggest category" question is one tool call, not one per category', async () => {
  // The question that used to end in a cut-off reply (finding F5).
  const { model, requests } = scriptedModel([
    toolCallReply('query_transactions', {
      ...foodInOctober,
      category: null,
      groupBy: 'category',
      limit: 1,
    }),
    textReply('Transfers out, at ₦150,000.00.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, account, question: 'biggest category in October?', now });

  assert.equal(outcome.stepCount, 2);
  assert.equal(outcome.toolCalls.length, 1);
  const output = outcome.toolCalls[0]?.output as { groups: { label: string; totalFormatted: string }[] };
  assert.deepEqual(output.groups.map((group) => [group.label, group.totalFormatted]), [['Transfers out', '₦150,000.00']]);

  // And the ranking reaches the model without any kobo figure in it.
  const sentToModel = JSON.stringify(requests[1]?.prompt.filter((message) => message.role === 'tool'));
  assert.match(sentToModel, /Transfers out/);
  assert.doesNotMatch(sentToModel, /Kobo/);
});

test('"this month" and "last month" are worked out in code', () => {
  assert.deepEqual(monthRange('2026-12-01', 0), { name: 'December 2026', from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(monthRange('2026-12-01', -1), { name: 'November 2026', from: '2026-11-01', to: '2026-11-30' });
  // Back across the year end.
  assert.deepEqual(monthRange('2027-01-15', -1), { name: 'December 2026', from: '2026-12-01', to: '2026-12-31' });
  // February, in an ordinary year and a leap year.
  assert.equal(monthRange('2027-03-31', -1).to, '2027-02-28');
  assert.equal(monthRange('2028-03-31', -1).to, '2028-02-29');
});

test('the prompt states those dates, so the model copies them', () => {
  const prompt = buildChatInstructions('2026-12-01', '2026-10-01', '2026-11-26');

  assert.match(prompt, /"Last month" is November 2026: 2026-11-01 to 2026-11-30/);
  assert.match(prompt, /"This month" is December 2026: 2026-12-01 to 2026-12-31/);
  // The rule that made the model refuse totals across categories is gone.
  assert.doesNotMatch(prompt, /one category at a time/);
});

// --- added after the question bank run of 1 December 2026 ---

test('"the last two weeks" and the other relative periods count back from today', () => {
  const byPhrase = (today: string) =>
    Object.fromEntries(relativeRanges(today).map((range) => [range.phrase, [range.from, range.to]]));

  // 1 December 2026 is a Tuesday. The data ends on 26 November; that must not matter.
  const december = byPhrase('2026-12-01');
  assert.deepEqual(december['yesterday'], ['2026-11-30', '2026-11-30']);
  // N days ending today, today included: 14 days back from 1 Dec starts on 18 Nov.
  assert.deepEqual(december['the last 14 days or two weeks'], ['2026-11-18', '2026-12-01']);
  assert.deepEqual(december['the last 30 days'], ['2026-11-02', '2026-12-01']);
  assert.deepEqual(december['this week'], ['2026-11-30', '2026-12-01']); // Monday to today
  assert.deepEqual(december['last week'], ['2026-11-23', '2026-11-29']); // Monday to Sunday
  assert.deepEqual(december['this year'], ['2026-01-01', '2026-12-01']);

  // Across a year end. 1 January 2024 was a Monday.
  const january = byPhrase('2024-01-03');
  assert.deepEqual(january['this week'], ['2024-01-01', '2024-01-03']);
  assert.deepEqual(january['last week'], ['2023-12-25', '2023-12-31']);
  assert.deepEqual(january['the last 7 days'], ['2023-12-28', '2024-01-03']);
  // And across a leap day.
  assert.deepEqual(byPhrase('2024-03-01')['yesterday'], ['2024-02-29', '2024-02-29']);
});

test('the prompt states the relative periods and the three rules behind the flagged answers', () => {
  const prompt = buildChatInstructions('2026-12-01', '2026-10-01', '2026-11-26');

  assert.match(prompt, /the last 14 days or two weeks = 2026-11-18 to 2026-12-01/);
  assert.match(prompt, /yesterday = 2026-11-30;/);
  assert.match(prompt, /never from the last date in the data/);
  assert.match(prompt, /set order to asc/);
  assert.match(prompt, /measure net/);
  assert.match(prompt, /Name a result by what you looked up/);
});

test('for a net question the model is sent money in, money out and the difference, and no plain total', async () => {
  const { model, requests } = scriptedModel([
    toolCallReply('query_transactions', {
      ...foodInOctober,
      category: null,
      measure: 'net',
    }),
    textReply('₦650,000.00 came in and ₦354,338.00 went out, which leaves ₦295,662.00.'),
  ]);

  await answerQuestion({ model, transactions, account, question: 'How much did I save in October?', now });

  const sentToModel = JSON.stringify(requests[1]?.prompt.filter((message) => message.role === 'tool'));
  assert.match(sentToModel, /"moneyInFormatted":"₦650,000.00"/);
  assert.match(sentToModel, /"moneyOutFormatted":"₦354,338.00"/);
  assert.match(sentToModel, /"netFormatted":"₦295,662.00"/);
  assert.match(sentToModel, /"netIs":"more_in_than_out"/);
  // ₦1,004,338.00 is income PLUS spending: a real sum, and a meaningless one.
  assert.doesNotMatch(sentToModel, /totalFormatted/);
  assert.doesNotMatch(sentToModel, /Kobo/);
});

test('for any other measure the model is not sent the net field at all', async () => {
  const { model, requests } = scriptedModel([toolCallReply('query_transactions', foodInOctober), textReply('₦18,500.00.')]);

  await answerQuestion({ model, transactions, account, question: 'food in October?', now });

  const sentToModel = JSON.stringify(requests[1]?.prompt.filter((message) => message.role === 'tool'));
  assert.match(sentToModel, /"totalFormatted":"₦18,500.00"/);
  assert.doesNotMatch(sentToModel, /"net"/);
});

// --- added while clearing the remaining flagged questions ---

test('a bills total that includes estimates reaches the model with "approximately" already on it', async () => {
  // Two of the four bills are estimates. The word used to be left to a prompt
  // rule and appeared in some answers only (q049, q054).
  const { model, requests } = scriptedModel([
    toolCallReply('get_upcoming_bills', {}),
    toolCallReply('check_affordability', { amountNaira: 85_000 }),
    textReply('done'),
  ]);

  // The file's usual `now` is 29 November, when no bill falls before payday
  // on the 1st. On 1 December the next payday is 1 January and all four count.
  const firstOfDecember = new Date('2026-12-01T12:00:00+01:00');
  const outcome = await answerQuestion({
    model,
    transactions,
    account,
    question: 'bills, and can I afford shoes?',
    now: firstOfDecember,
  });

  const sentToModel = JSON.stringify(requests[2]?.prompt.filter((message) => message.role === 'tool'));
  assert.match(sentToModel, /"totalFormatted":"approximately ₦56,186.00"/);
  assert.match(sentToModel, /"billsBeforePaydayFormatted":"approximately ₦56,186.00"/);
  // The window line is for the app (P1 batch 5); the model is not sent it.
  assert.doesNotMatch(sentToModel, /to payday on/);
  // Only the total is marked; a figure that is not the bills total is left alone.
  assert.match(sentToModel, /"balanceFormatted":"₦811,516.00"/);
  // Code and the app still get the clean amount.
  assert.equal((outcome.toolCalls[0]?.output as { totalFormatted: string }).totalFormatted, '₦56,186.00');
});

test('the prompt tells the model to copy the period, keep "approximately", and not take a date from the user', () => {
  const prompt = buildChatInstructions('2026-12-01', '2026-10-01', '2026-11-26');

  assert.match(prompt, /must contain applied\.period, copied word for word/);
  assert.match(prompt, /begins with the word "approximately"/);
  assert.match(prompt, /working from today's actual date, 1 December 2026/);
  assert.match(prompt, /never start a line with a number, a dash or a bullet/);
});

test('an affordability result reaches the model with one "what is left" figure, not three', async () => {
  const firstOfDecember = new Date('2026-12-01T12:00:00+01:00');
  const sentFor = async (amountNaira: number) => {
    const { model, requests } = scriptedModel([toolCallReply('check_affordability', { amountNaira }), textReply('done')]);
    await answerQuestion({ model, transactions, account, question: 'can I afford it?', now: firstOfDecember });
    return JSON.stringify(requests[1]?.prompt.filter((message) => message.role === 'tool'));
  };

  // It fits: what is left after the purchase, and no shortfall to misquote.
  const fits = await sentFor(50_000);
  assert.match(fits, /"leftAfterPurchaseFormatted":"₦705,330.00"/);
  assert.doesNotMatch(fits, /shortfallFormatted/);
  // On a real run "₦755,330.00" (before the purchase) was reported as what was left after it.
  assert.doesNotMatch(fits, /availableFormatted/);
  assert.doesNotMatch(fits, /755,330/);

  // It does not fit: the shortfall, and no negative "left" figure.
  const tooMuch = await sentFor(800_000);
  assert.match(tooMuch, /"shortfallFormatted":"₦44,670.00"/);
  assert.doesNotMatch(tooMuch, /leftAfterPurchaseFormatted/);
  assert.doesNotMatch(tooMuch, /availableFormatted/);
});

test('only the estimated bills carry "approximately"; an exact bill does not', async () => {
  const { model, requests } = scriptedModel([toolCallReply('get_upcoming_bills', {}), textReply('done')]);
  await answerQuestion({
    model,
    transactions,
    account,
    question: 'bills?',
    now: new Date('2026-12-01T12:00:00+01:00'),
  });

  const sentToModel = JSON.stringify(requests[1]?.prompt.filter((message) => message.role === 'tool'));
  assert.match(sentToModel, /"name":"DSTV"[^}]*"amountFormatted":"₦24,500.00"/);
  assert.match(sentToModel, /"name":"Netflix"[^}]*"amountFormatted":"approximately ₦16,683.00"/);
  assert.match(sentToModel, /"dueInWords":"in 14 days, on 15 December 2026"/);
});

// --- The currency guard (q062) ---

test('a price in dollars: check_affordability is not offered to the model, and a note forbids converting', async () => {
  const toolNames = (request: { tools?: { name: string }[] } | undefined) => request?.tools?.map((tool) => tool.name);
  const system = (request: { prompt: { role: string }[] } | undefined) =>
    JSON.stringify(request?.prompt.filter((message) => message.role === 'system'));

  const dollars = scriptedModel([textReply('I can only check a price in naira. What is the price in naira?')]);
  await answerQuestion({ model: dollars.model, transactions, account, now, question: 'Can I afford $100 headphones?' });

  // The tool is gone from the request itself: the model is not told it exists.
  assert.deepEqual(toolNames(dollars.requests[0]), ['query_transactions', 'get_balance', 'get_upcoming_bills']);
  assert.match(system(dollars.requests[0]), /foreign currency \(USD\)/);
  assert.match(system(dollars.requests[0]), /Never convert the price to naira/);

  // The same question in naira is untouched: all four tools, and no note.
  const naira = scriptedModel([textReply('What is the price?')]);
  await answerQuestion({ model: naira.model, transactions, account, now, question: 'Can I afford ₦85,000 headphones?' });
  assert.deepEqual(toolNames(naira.requests[0]), [
    'query_transactions',
    'get_balance',
    'get_upcoming_bills',
    'check_affordability',
  ]);
  assert.doesNotMatch(system(naira.requests[0]), /foreign currency/);
});

test('a model that converts anyway and asks for check_affordability does not get it run', async () => {
  // The failure from the real run: amountNaira 10000 for "$100". With the tool
  // withheld, the SDK has nothing to run under that name and reports an error
  // back to the model instead of a verdict.
  const steps: ChatStep[] = [];
  const { model } = scriptedModel([
    toolCallReply('check_affordability', { amountNaira: 10000 }),
    textReply('I can only check a price in naira. What is the price in naira?'),
  ]);

  const outcome = await answerQuestion({
    model,
    transactions,
    account,
    now,
    question: 'Can I afford $100 headphones?',
    onStep: (step) => steps.push(step),
  });

  const call = steps[0]?.toolCalls[0];
  assert.equal(call?.toolName, 'check_affordability');
  assert.equal(call?.output, null, 'no affordability result was produced');
  assert.notEqual(call?.error, null);
  assert.equal(outcome.answer, 'I can only check a price in naira. What is the price in naira?');
});
