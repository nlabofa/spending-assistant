import { randomUUID } from 'node:crypto';

import {
  ChatRequestSchema,
  ChatStreamRequestSchema,
  FOLLOW_UPS_PART_TYPE,
  STREAM_ERROR_MESSAGE,
  type Account,
  type ChatResponse,
  type ChatUsage,
  type Transaction,
} from '@spending-assistant/shared';
import {
  type LanguageModel,
  pipeUIMessageStreamToResponse,
  toUIMessageStream,
  ToolChoiceViolationError,
  type UIMessageChunk,
} from 'ai';
import { Router } from 'express';

import {
  answerQuestion,
  ChatError,
  formatChatStep,
  lagosDate,
  LAST_STEP_NOTICE,
  MAX_STEPS,
  NO_ANSWER_FALLBACK,
  streamAnswer,
} from '../ai/chat';
import { addUsage, costUsd, formatUsage, formatUsd, modelIdOf, NO_USAGE } from '../ai/cost';
import type { FollowUpResult, FollowUpSuggester } from '../ai/follow-ups';
import { lastStepAnswer, type Lookup } from '../ai/last-step';
import { toModelHistory } from '../ai/history';
import { systemClock, type Clock } from '../clock';

/**
 * A marker, never shown to anyone. toUIMessageStream turns a failed stream into
 * an "error" chunk carrying whatever text its onError returns. For the one
 * error that is not a failure (a tool call on the answer-only last step) we
 * return this marker, and withFallbackText replaces that chunk with the
 * fallback sentence.
 */
const TOOLS_OFF_VIOLATION = '__tools_off_violation__';

/**
 * Keeps text the model writes BEFORE a tool call out of the answer.
 *
 * Found in the question bank runs. Asked about fuel, the model wrote "I will
 * check your total spending in the Transport category." and THEN called the
 * tool. The app joins every piece of text in a message, so the user saw
 * "...in the Transport category.You spent a total of..." with no space: a
 * status line glued to the answer. The app already shows what was looked up,
 * from the tool call itself, so that sentence adds nothing.
 *
 * The difficulty is that text arrives before we know whether a tool call
 * follows it. So, per step:
 *
 *   - A step that comes straight after tool results is "the answer". Its text
 *     is passed on as it arrives, so the answer still streams word by word.
 *   - In any other step (the first one, mainly) text is HELD. If a tool call
 *     then appears in that step, the held text was a preamble and is dropped.
 *     If the step ends without one, the text was the answer (a decline, or
 *     "what is the price?") and is sent then.
 *
 * The cost: an answer that needs no tool appears all at once when its step
 * ends, instead of word by word. Those answers are a sentence long.
 *
 * Not covered: a preamble in a step that follows tool results (it has already
 * been sent by the time the tool call appears). A prompt rule asks the model
 * not to write one.
 */
function withoutTextBeforeToolCalls(stream: ReadableStream<UIMessageChunk>): ReadableStream<UIMessageChunk> {
  let held: UIMessageChunk[] = [];
  let holding = true; // the first step has no tool results before it
  let toolCalledInStep = false;

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        switch (chunk.type) {
          case 'start-step':
            held = [];
            toolCalledInStep = false;
            break;

          case 'text-start':
          case 'text-delta':
          case 'text-end':
            if (holding && !toolCalledInStep) {
              held.push(chunk);
              return;
            }
            break;

          case 'tool-input-start':
          case 'tool-input-available':
            // A tool call in this step: whatever text came before it was a preamble.
            held = [];
            toolCalledInStep = true;
            break;

          case 'finish-step':
            // No tool call, so the held text was the answer.
            for (const heldChunk of held) controller.enqueue(heldChunk);
            held = [];
            // The next step streams live only if this one ran tools.
            holding = !toolCalledInStep;
            break;

          default:
            break;
        }
        controller.enqueue(chunk);
      },
      // A stream that ends mid-step (an error) still delivers what was held.
      flush(controller) {
        for (const heldChunk of held) controller.enqueue(heldChunk);
      },
    }),
  );
}

/**
 * Checks the text of the answer-only last step before it is sent (q077).
 *
 * The streamed twin of the check in answerQuestion(). The rule itself is in
 * ai/last-step.ts: text that does not report every lookup that was made is
 * dropped, and the server's summary of the lookups is sent in its place.
 *
 * A stream cannot take text back once it is on the phone, so the text of the
 * LAST step only is held here until that step ends, then checked, then sent:
 * the model's own chunks, untouched; or its text with a closing "Now I will
 * check..." cut off; or the summary. The last two are sent as one piece.
 * The tool results it checks against are collected from the chunks going by.
 *
 * The cost: an answer written on the last step appears all at once when it is
 * complete, not word by word. Only a question that used every lookup step gets
 * there, and it has already waited through four lookups. Every other answer
 * streams exactly as before: this filter passes their chunks straight through.
 */
function withLastStepCheck(
  stream: ReadableStream<UIMessageChunk>,
  onChanged: (change: 'replaced' | 'trimmed') => void,
): ReadableStream<UIMessageChunk> {
  let stepsStarted = 0;
  const toolNames = new Map<string, string>();
  const lookups: Lookup[] = [];
  let held: UIMessageChunk[] = [];

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        if (chunk.type === 'start-step') stepsStarted += 1;
        // A result chunk carries the call's id, not the tool's name, so the
        // name is remembered from the call chunk that came before it.
        if (chunk.type === 'tool-input-available') toolNames.set(chunk.toolCallId, chunk.toolName);
        if (chunk.type === 'tool-output-available') {
          lookups.push({ toolName: toolNames.get(chunk.toolCallId) ?? '', output: chunk.output });
        }

        const onLastStep = stepsStarted >= MAX_STEPS;
        if (onLastStep && (chunk.type === 'text-start' || chunk.type === 'text-delta' || chunk.type === 'text-end')) {
          held.push(chunk);
          return;
        }

        if (onLastStep && chunk.type === 'finish-step' && held.length > 0) {
          const modelText = held.map((heldChunk) => (heldChunk.type === 'text-delta' ? heldChunk.delta : '')).join('');
          const checked = lastStepAnswer(modelText, lookups);
          if (checked.replaced || checked.trimmed) {
            // Changed text is sent as one piece: the summary, or the model's
            // text with its closing promise cut off.
            const id = checked.replaced ? 'last-step-summary' : 'last-step-trimmed';
            controller.enqueue({ type: 'text-start', id });
            controller.enqueue({ type: 'text-delta', id, delta: checked.text });
            controller.enqueue({ type: 'text-end', id });
            onChanged(checked.replaced ? 'replaced' : 'trimmed');
          } else {
            for (const heldChunk of held) controller.enqueue(heldChunk);
          }
          held = [];
        }
        controller.enqueue(chunk);
      },
      // A stream that ends mid-step (an error) still delivers what was held.
      flush(controller) {
        for (const heldChunk of held) controller.enqueue(heldChunk);
      },
    }),
  );
}

/**
 * Marks an answer written on the answer-only last step as possibly incomplete.
 *
 * The streamed twin of what answerQuestion() does for POST /chat: it counts
 * the steps as they start, and if the run reached MAX_STEPS and the model
 * wrote an answer, adds LAST_STEP_NOTICE as one more piece of text just before
 * the final "finish" chunk. Why the server says this and not the model: see
 * LAST_STEP_NOTICE in ai/chat.ts.
 */
function withLastStepNotice(stream: ReadableStream<UIMessageChunk>): ReadableStream<UIMessageChunk> {
  let stepsStarted = 0;
  let sawText = false;
  let sawError = false;

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        if (chunk.type === 'start-step') stepsStarted += 1;
        if (chunk.type === 'text-delta' && chunk.delta.trim() !== '') sawText = true;
        if (chunk.type === 'error') sawError = true;

        if (chunk.type === 'finish' && stepsStarted >= MAX_STEPS && sawText && !sawError) {
          controller.enqueue({ type: 'text-start', id: 'last-step-notice' });
          // The app joins the pieces of text in a message, so the space matters.
          controller.enqueue({ type: 'text-delta', id: 'last-step-notice', delta: ` ${LAST_STEP_NOTICE}` });
          controller.enqueue({ type: 'text-end', id: 'last-step-notice' });
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

/**
 * Adds the follow-up questions to the end of a streamed answer (P1 batch 5).
 *
 * It watches the chunks go by and keeps each tool call's name and arguments,
 * which is what the second model call needs (ai/follow-ups.ts). If that call
 * returns questions, they are sent as one extra chunk just before "finish":
 *
 *   {"type":"data-follow-ups","data":{"questions":["How much did I save in October 2026?"]}}
 *
 * useChat turns that into a part on the message, which the app draws as chips.
 *
 * WHEN the second call starts matters. The first version started it at
 * "finish", once the whole answer existed, and passed it the answer. Measured
 * over the question bank it took about 2.2 seconds, and the request stays
 * open until it returns, so Send was blocked for 2.2 seconds after every
 * answer. But the call does not need the answer: the question and the lookups
 * say what the turn was about. So it now starts the moment a tool result
 * comes back, and runs while the model writes the answer from that result.
 * At "finish" the stream waits only for whatever is left of the call. Both
 * times are logged.
 *
 * The cost of starting early: if the model's next step is another round of
 * lookups, the call was started on incomplete information. It is abandoned
 * and a new one starts after the next result. Abandoned calls are still paid
 * for, so they are counted and logged.
 *
 * `transform` may be async: the stream waits for it. That is how "finish" is
 * held back until the chips are ready.
 *
 * No suggestions are sent when there is nothing sound to build on: the run
 * failed, wrote no answer, made no successful lookup (a decline, or a request
 * for a missing detail), or ended on the answer-only last step.
 *
 * A failure here must never cost the user their answer, so every error from
 * `suggest` is caught and reported through `onDone`; the stream finishes as usual.
 */
type FollowUpOutcome = {
  result: FollowUpResult | null;
  /** How long the second call took, and how long "finish" was held back for it. */
  callMs: number;
  waitedMs: number;
  /** Calls started and then dropped because another lookup followed. */
  abandoned: number;
  /**
   * What the abandoned calls used. They are paid for although nothing of
   * theirs is shown, so they belong in the request's cost. Only calls that
   * had returned by the end of the request are in this sum...
   */
  abandonedUsage: ChatUsage;
  /** ...and this is how many had not returned (or had failed), so are not counted. */
  abandonedUncounted: number;
  skipped: string | null;
};

function withFollowUps(
  stream: ReadableStream<UIMessageChunk>,
  suggest: (turn: { toolCalls: { toolName: string; input: unknown }[] }) => Promise<FollowUpResult>,
  onDone: (outcome: FollowUpOutcome) => void,
): ReadableStream<UIMessageChunk> {
  let stepsStarted = 0;
  let toolOutputs = 0;
  let sawText = false;
  let sawError = false;
  const toolCalls: { toolName: string; input: unknown }[] = [];
  // The second call, once started. It resolves to null on any failure, so
  // nothing here can reject while nobody is awaiting it.
  let pending: Promise<{ result: FollowUpResult | null; callMs: number }> | null = null;
  // Every call started, with what it used once it has returned. An abandoned
  // call is not awaited (that would hold the stream for a result nobody
  // wants), so its usage is read here only if it has arrived by the end.
  type Started = { usage: ChatUsage | null; abandoned: boolean };
  const started: Started[] = [];
  let current: Started | null = null;

  const start = () => {
    const startedAt = Date.now();
    const call: Started = { usage: null, abandoned: false };
    started.push(call);
    current = call;
    pending = suggest({ toolCalls: [...toolCalls] }).then(
      (result) => {
        call.usage = result.usage;
        return { result, callMs: Date.now() - startedAt };
      },
      // Timeout, provider failure or a reply that did not fit the schema.
      () => ({ result: null, callMs: Date.now() - startedAt }),
    );
  };
  const abandon = () => {
    if (current !== null) current.abandoned = true;
    current = null;
    pending = null;
  };
  /** The abandoned calls, as a count and as tokens. */
  const abandonedSoFar = () => {
    const calls = started.filter((call) => call.abandoned);
    const counted = calls.flatMap((call) => (call.usage === null ? [] : [call.usage]));
    return {
      abandoned: calls.length,
      abandonedUsage: counted.reduce(addUsage, NO_USAGE),
      abandonedUncounted: calls.length - counted.length,
    };
  };

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      async transform(chunk, controller) {
        if (chunk.type === 'start-step') stepsStarted += 1;
        if (chunk.type === 'tool-output-available') {
          toolOutputs += 1;
          // A result is in: the next step is most likely the answer. Not when
          // that next step is the last allowed one, whose answer gets no chips.
          if (pending === null && stepsStarted + 1 < MAX_STEPS) start();
        }
        if (chunk.type === 'error') sawError = true;
        if (chunk.type === 'tool-input-available') {
          toolCalls.push({ toolName: chunk.toolName, input: chunk.input });
          // Another lookup, in a later step than the one a call was started
          // after: what was started is out of date. Drop it; the next result
          // starts a new one. (Two tools called in the SAME step do not get
          // here with a call pending: both calls arrive before either result.)
          abandon();
        }
        if (chunk.type === 'text-delta' && chunk.delta.trim() !== '') sawText = true;

        if (chunk.type === 'finish') {
          const skipped = sawError
            ? 'the run failed'
            : !sawText
              ? 'no answer'
              : toolOutputs === 0
                ? 'no lookup was made'
                : stepsStarted >= MAX_STEPS
                  ? 'the answer came from the last step'
                  : null;
          if (skipped !== null || pending === null) {
            // A call still running for an answer that gets no chips is abandoned too.
            abandon();
            onDone({
              result: null,
              callMs: 0,
              waitedMs: 0,
              ...abandonedSoFar(),
              skipped: skipped ?? 'no lookup was made',
            });
          } else {
            const waitStartedAt = Date.now();
            const { result, callMs } = await pending;
            if (result !== null && result.questions.length > 0) {
              controller.enqueue({ type: FOLLOW_UPS_PART_TYPE, data: { questions: result.questions } });
            }
            onDone({
              result,
              callMs,
              waitedMs: Date.now() - waitStartedAt,
              ...abandonedSoFar(),
              skipped: result === null ? 'the suggestions call failed' : null,
            });
          }
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

/**
 * Guarantees a streamed reply contains some text.
 *
 * A run can end with nothing written: the step limit was reached, or a reply
 * was cut off at the output cap. POST /chat handles that by swapping in a
 * fallback answer before it responds. A stream cannot swap anything, because
 * earlier chunks are already on the phone, so this sits in the pipe instead: it
 * passes every chunk through untouched, remembers whether any text went by,
 * and, if none did, adds the fallback sentence just before the final "finish"
 * chunk. The app needs no special case: it receives ordinary text chunks.
 *
 * A TransformStream is the web-standard way to do this: `transform` runs once
 * per chunk and decides what to pass on.
 */
function withFallbackText(stream: ReadableStream<UIMessageChunk>): ReadableStream<UIMessageChunk> {
  let sawText = false;
  let sawError = false;

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        if (chunk.type === 'text-delta' && chunk.delta.trim() !== '') sawText = true;

        // The model asked for a tool on the answer-only last step (see
        // TOOLS_OFF_VIOLATION). That is "no answer", not a failure: swap the
        // error for the fallback sentence, as ordinary text.
        if (chunk.type === 'error' && chunk.errorText === TOOLS_OFF_VIOLATION) {
          if (!sawText) {
            controller.enqueue({ type: 'text-start', id: 'fallback' });
            controller.enqueue({ type: 'text-delta', id: 'fallback', delta: NO_ANSWER_FALLBACK });
            controller.enqueue({ type: 'text-end', id: 'fallback' });
            sawText = true;
          }
          return;
        }
        // A failed run already tells the app what happened through its error chunk.
        if (chunk.type === 'error') sawError = true;

        if (chunk.type === 'finish' && !sawText && !sawError) {
          controller.enqueue({ type: 'text-start', id: 'fallback' });
          controller.enqueue({ type: 'text-delta', id: 'fallback', delta: NO_ANSWER_FALLBACK });
          controller.enqueue({ type: 'text-end', id: 'fallback' });
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

/**
 * POST /chat
 *
 * Body: { question: string }
 * 200: { answer, hitStepLimit, steps, usage }   (see ChatResponseSchema)
 * 400: the request body is wrong (the caller's fault)
 * 500: a tool outside the allowlist ran (our bug; no answer is returned)
 * 502: the model provider call failed (the upstream's fault)
 * 503: no OPENAI_API_KEY on this server (AI is switched off)
 *
 * Not streaming: the whole answer is returned in one JSON body. Streaming is M4.
 *
 * `getModel`, `transactions` and `account` are passed in so tests can mount this router
 * with a mock model and their own rows.
 *
 * `suggestFollowUps` is the second model call that proposes follow-up chips
 * for a streamed answer. It is passed in, and off (null) unless the caller
 * supplies it: the server's index.ts does, and a test only does when it is
 * testing the chips. A second model call is a cost, so it is switched on in
 * one visible place.
 *
 * `clock` says what day it is. The real clock unless the caller passes another:
 * index.ts passes a pinned one for an eval run (see clock.ts).
 */
export function createChatRouter(
  getModel: () => LanguageModel | null,
  transactions: readonly Transaction[],
  account: Account,
  suggestFollowUps: FollowUpSuggester | null = null,
  clock: Clock = systemClock,
): Router {
  const router = Router();

  router.post('/chat', async (req, res) => {
    // 1. Validate before spending tokens. The length cap in the schema is also
    // a cost control: the question is sent to the model on every step.
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Body must be { "question": string }',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const model = getModel();
    if (model === null) {
      res.status(503).json({
        error: 'ai_disabled',
        message: 'OPENAI_API_KEY is not set on the server',
      });
      return;
    }

    // A short id on every log line, so the lines of two requests that overlap
    // in time can be told apart.
    const requestId = randomUUID().slice(0, 8);
    const log = (line: string) => console.log(`[chat ${requestId}] ${line}`);
    const startedAt = Date.now();

    // Fine for fixtures. With real users, the question and tool results are
    // personal financial data: log ids and counts instead, or send the detail
    // to a tracing tool with access control (Langfuse, the optional extra after M3).
    log(`question: ${JSON.stringify(parsed.data.question)}`);

    try {
      // 2. Run the loop. Each step is logged as it finishes, not at the end.
      const outcome = await answerQuestion({
        model,
        transactions,
        account,
        question: parsed.data.question,
        now: clock(),
        onStep: (step) => formatChatStep(step).forEach(log),
      });

      log(
        `done: ${outcome.stepCount} step(s), ${outcome.toolCalls.length} tool call(s), ` +
          // Tokens, how many were cached, and the cost in dollars (ai/cost.ts).
          // This route makes no follow-up call, so this is the whole request.
          `${formatUsage(outcome.usage, modelIdOf(model))}, ` +
          `${Date.now() - startedAt} ms${outcome.stepCount >= MAX_STEPS ? ', LAST STEP WAS ANSWER-ONLY' : ''}` +
          `${outcome.lastStepReplaced ? ', LAST STEP TEXT REPLACED' : ''}` +
          `${outcome.hitStepLimit ? ', HIT STEP LIMIT' : ''}`,
      );

      const body: ChatResponse = {
        answer: outcome.answer,
        hitStepLimit: outcome.hitStepLimit,
        steps: outcome.steps,
        usage: outcome.usage,
      };
      res.json(body);
    } catch (error) {
      if (error instanceof ChatError) {
        log(`failed: ${error.code} after ${Date.now() - startedAt} ms`);
        // tool_not_allowed means our own allowlist filter was bypassed: that is
        // a server bug (500), not an upstream failure (502).
        res.status(error.code === 'tool_not_allowed' ? 500 : 502).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      throw error; // unknown bug: let Express's error handler return a 500
    }
  });

  /**
   * POST /chat/stream (M4)
   *
   * Body: { messages: UIMessage[] }, the whole conversation, as useChat sends it.
   * 200: a stream of Server-Sent Events (content-type text/event-stream). Each
   *      event is one line, `data: {json}`, and the JSON is a typed chunk:
   *
   *        {"type":"start"}                                   a new assistant message
   *        {"type":"tool-input-available","toolName":...}     the model asked for a tool
   *        {"type":"tool-output-available","output":...}      our code ran it
   *        {"type":"text-delta","delta":"You spent"}          a piece of the answer
   *        {"type":"finish"}                                  the message is complete
   *
   *      then `data: [DONE]`. useChat reads these and builds the message for us.
   * 400 / 503: as for POST /chat, as ordinary JSON, because nothing has been
   *      streamed yet.
   *
   * After the first chunk is sent the status code is already 200 and cannot
   * change, so a failure mid-answer travels inside the stream as an
   * {"type":"error"} chunk instead.
   */
  router.post('/chat/stream', (req, res) => {
    // 1. Validate the shape, then reduce the client's history to plain text.
    const parsed = ChatStreamRequestSchema.safeParse(req.body);
    const history = parsed.success ? toModelHistory(parsed.data.messages) : null;
    if (!parsed.success || history === null || !history.ok) {
      res.status(400).json({
        error: 'invalid_request',
        message:
          history !== null && !history.ok
            ? history.message
            : 'Body must be { "messages": [{ role, parts }] } with roles "user" or "assistant"',
      });
      return;
    }

    const model = getModel();
    if (model === null) {
      res.status(503).json({
        error: 'ai_disabled',
        message: 'OPENAI_API_KEY is not set on the server',
      });
      return;
    }

    const requestId = randomUUID().slice(0, 8);
    const log = (line: string) => console.log(`[chat ${requestId}] ${line}`);
    const startedAt = Date.now();
    // Read once, so the answer and its follow-up chips agree on the date even
    // if midnight passes between the two model calls.
    const now = clock();
    log(`stream question: ${JSON.stringify(history.question)} (${history.messages.length} message(s) of history)`);

    // The cost of this request. One request can make several model calls: the
    // steps of the answer, the follow-up call, and any follow-up calls that
    // were started and abandoned. Each is logged on its own line with its own
    // dollar figure; this adds them up into one "cost:" line, which is the
    // number to sum over a day or to compare between two versions of a prompt.
    //
    // The two parts are reported by two different callbacks, in no fixed
    // order, so each stores its part and the line is written once both are in.
    const modelId = modelIdOf(model);
    let answerUsage: ChatUsage | null = null;
    // With the chips switched off there is no second part to wait for.
    let followUpCost: { used: ChatUsage | null; abandoned: ChatUsage; uncounted: number } | null =
      suggestFollowUps === null ? { used: null, abandoned: NO_USAGE, uncounted: 0 } : null;
    let costLogged = false;
    const logCost = () => {
      if (costLogged || answerUsage === null || followUpCost === null) return;
      costLogged = true;
      const parts = [`answer ${formatUsd(costUsd(answerUsage, modelId))}`];
      let total = answerUsage;
      if (followUpCost.used !== null) {
        parts.push(`follow-ups ${formatUsd(costUsd(followUpCost.used, modelId))}`);
        total = addUsage(total, followUpCost.used);
      }
      if (followUpCost.abandoned.inputTokens !== null) {
        parts.push(`abandoned follow-up calls ${formatUsd(costUsd(followUpCost.abandoned, modelId))}`);
        total = addUsage(total, followUpCost.abandoned);
      }
      log(
        `cost: ${formatUsd(costUsd(total, modelId))} for this request (${parts.join(' + ')})` +
          (followUpCost.uncounted > 0
            ? `, ${followUpCost.uncounted} abandoned follow-up call(s) had not returned and are NOT counted`
            : ''),
      );
    };

    // 2. Start the loop. This returns at once; the model call happens as the
    // response is read. Same controls and same step log as POST /chat.
    const result = streamAnswer({
      model,
      transactions,
      account,
      messages: history.messages,
      now,
      onStep: (step) => formatChatStep(step).forEach(log),
      onEnd: (summary) => {
        if (summary.disallowedTool !== null) {
          console.error(`[chat ${requestId}] ALERT: tool "${summary.disallowedTool}" ran but is not on the allowlist`);
        }
        log(
          `done: ${summary.stepCount} step(s), ${summary.toolCallCount} tool call(s), ` +
            `${formatUsage(summary.usage, modelId)}, ` +
            `${Date.now() - startedAt} ms${summary.stepCount >= MAX_STEPS ? ', LAST STEP WAS ANSWER-ONLY' : ''}` +
            `${summary.hitStepLimit ? ', HIT STEP LIMIT' : ''}` +
            `${summary.cutOff ? ', CUT OFF AT OUTPUT CAP' : ''}`,
        );
        answerUsage = summary.usage;
        logCost();
      },
      onError: (error) => log(`failed: ${error.code} after ${Date.now() - startedAt} ms`),
      // So a run where the tool was withheld can be told apart in the log.
      onForeignPrice: (code) => log(`price in a foreign currency (${code}): check_affordability withheld for this request`),
    });

    // 3. Translate and send. Two layers, both from the AI SDK:
    //    toUIMessageStream            model events → the typed chunks above
    //    pipeUIMessageStreamToResponse  chunks → `data: ...` lines on an Express response
    const answered = withLastStepNotice(
      withLastStepCheck(
        withoutTextBeforeToolCalls(
          toUIMessageStream({
            stream: result.stream,
            // What the phone is told when the stream fails. Never the raw error:
            // provider errors can echo the request, including the system prompt.
            onError: (error) => (ToolChoiceViolationError.isInstance(error) ? TOOLS_OFF_VIOLATION : STREAM_ERROR_MESSAGE),
          }),
        ),
        // The model's own text is already in the step log just above this line.
        (change) =>
          log(
            change === 'replaced'
              ? 'last step: the text did not report every lookup; REPLACED with the server\'s summary'
              : 'last step: a closing promise of a further lookup was TRIMMED from the text',
          ),
      ),
    );

    // The follow-up chips: a second model call once the answer is complete.
    const withChips =
      suggestFollowUps === null
        ? answered
        : withFollowUps(
            answered,
            ({ toolCalls }) =>
              suggestFollowUps({
                model,
                transactions,
                account,
                today: lagosDate(now),
                question: history.question,
                toolCalls,
                // Every user message in the history, so a chip never repeats one.
                asked: history.messages.flatMap((message) =>
                  message.role === 'user' && typeof message.content === 'string' ? [message.content] : [],
                ),
              }),
            ({ result: followUps, callMs, waitedMs, abandoned, abandonedUsage, abandonedUncounted, skipped }) => {
              // Logged apart from the answer's own "done" line, so the cost of
              // the second call can be read (and added up) on its own.
              log(
                (followUps === null
                  ? `follow-ups: none (${skipped})`
                  : `follow-ups: kept ${followUps.questions.length} of ${followUps.proposed} proposed, ` +
                      `${formatUsage(followUps.usage, modelId)}, ` +
                      `call ${callMs} ms, held the stream ${waitedMs} ms`) +
                  (abandoned > 0 ? `, ${abandoned} earlier call(s) abandoned` : ''),
              );
              followUpCost = { used: followUps?.usage ?? null, abandoned: abandonedUsage, uncounted: abandonedUncounted };
              logCost();
            },
          );

    void pipeUIMessageStreamToResponse({
      response: res,
      // Five small filters, innermost first. Order matters:
      //   1. preamble text is removed, so it never counts as an answer;
      //   2. text from the last step that leaves a lookup out is replaced by the server's summary;
      //   3. an answer from the last step gets its "may be incomplete" notice;
      //   4. a finished answer that used a lookup gets its follow-up chips;
      //   5. a run with no answer at all gets the fallback sentence (and no notice or chips).
      stream: withFallbackText(withChips),
    });
  });

  return router;
}
