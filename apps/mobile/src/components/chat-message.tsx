import {
  CATEGORY_LABELS,
  FOLLOW_UPS_PART_TYPE,
  FollowUpsDataSchema,
  type Category,
} from '@spending-assistant/shared';
import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDateRange, formatShortDate } from '@/lib/date';

import { AnswerEvidence, billsEvidenceOf, queryEvidenceOf } from './answer-evidence';
import { ThemedText } from './themed-text';
import { ThemedView } from './themed-view';

type MessagePart = UIMessage['parts'][number];

/**
 * Reads one field from a value that arrived over the network.
 *
 * A tool part's `input` and `output` are typed `unknown`, so every field is
 * checked before use instead of trusting the shape. Returns the field only if
 * it is a string or a number, which is all the status lines need.
 */
function field(value: unknown, key: string): string | number | null {
  if (typeof value !== 'object' || value === null || !(key in value)) return null;
  const found = (value as Record<string, unknown>)[key];
  return typeof found === 'string' || typeof found === 'number' ? found : null;
}

const stringField = (value: unknown, key: string) => {
  const found = field(value, key);
  return typeof found === 'string' ? found : null;
};

const numberField = (value: unknown, key: string) => {
  const found = field(value, key);
  return typeof found === 'number' ? found : null;
};

/** "3 transactions", "1 bill". */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The wording for one tool: what to say while it runs and once it has
 * returned. P1 turned this into a table because there are now four tools.
 *
 * An entry here is display text only. Which tools the model may call is
 * decided by the server's allowlist; a tool missing from this table still
 * works and gets the generic "Checking…" line.
 *
 * Every word comes from the tool's arguments or its result, which our server
 * validated or produced. None of it is the model's wording, so the user can
 * check the model's sentence against it.
 */
const TOOL_STATUS: Record<
  string,
  { running: (input: unknown) => string; done: (input: unknown, output: unknown) => string }
> = {
  query_transactions: {
    running: (input) => `Checking ${querySubject(input)}…`,
    done: (input, output) => {
      // `overall` is an object inside the result, so it is read in two steps.
      const overall =
        typeof output === 'object' && output !== null && 'overall' in output ? output.overall : null;
      const n = numberField(overall, 'transactionCount');
      const counted = n === null ? '' : ` · ${plural(n, 'transaction')}`;
      return `Checked ${querySubject(input)}${counted}`;
    },
  },
  get_balance: {
    running: () => 'Checking your balance…',
    done: (_input, output) => {
      const asOf = stringField(output, 'asOf');
      // The date matters: this balance is a fixture, not a live figure.
      return asOf === null ? 'Checked your balance' : `Checked your balance · as of ${formatShortDate(asOf)}`;
    },
  },
  get_upcoming_bills: {
    running: () => 'Checking bills before payday…',
    done: (_input, output) => {
      const payday = stringField(output, 'nextPayday');
      const n = numberField(output, 'billCount');
      const until = payday === null ? 'before payday' : `before payday on ${formatShortDate(payday)}`;
      return n === null ? `Checked bills ${until}` : `Checked bills ${until} · ${plural(n, 'bill')}`;
    },
  },
  check_affordability: {
    running: () => 'Checking your balance and bills…',
    done: (_input, output) => {
      // The price as the SERVER understood it. If the model misread "85k",
      // this line is where the user would see it.
      const price = stringField(output, 'amountFormatted');
      const n = numberField(output, 'billCount');
      const counted = n === null ? '' : ` · ${plural(n, 'bill')} before payday`;
      return price === null ? `Checked what you can afford${counted}` : `Checked if ${price} fits${counted}`;
    },
  },
};

/**
 * What a query looked at, from its arguments, e.g.
 *
 *   "Food & dining, 1–20 Nov 2026"
 *   "all spending by category, 1–31 Oct 2026"
 *   "Bolt, all dates"
 *   "money in, 1–31 Oct 2026"
 *
 * This line is how the user can catch a wrong reading of their question: the
 * wrong month, a merchant that was not applied, credits counted as spending.
 */
function querySubject(input: unknown): string {
  const category = stringField(input, 'category');
  const merchant = stringField(input, 'merchant');
  const groupBy = stringField(input, 'groupBy');
  const from = stringField(input, 'from');
  const to = stringField(input, 'to');
  const moneyIn = stringField(input, 'direction') === 'credit';
  // measure net counts both directions; order asc ranks smallest first.
  const net = stringField(input, 'measure') === 'net';
  const smallestFirst = stringField(input, 'order') === 'asc';

  // The most specific filter names the subject.
  const what =
    merchant ??
    (category !== null && category in CATEGORY_LABELS
      ? CATEGORY_LABELS[category as Category]
      : net
        ? 'money in and out'
        : moneyIn
          ? 'money in'
          : 'all spending');
  const ranked = groupBy === null ? what : `${what} by ${groupBy}`;
  const grouped = groupBy !== null && smallestFirst ? `${ranked}, smallest first` : ranked;

  const when =
    from !== null && to !== null
      ? formatDateRange(from, to)
      : from !== null
        ? `from ${formatShortDate(from)}`
        : to !== null
          ? `up to ${formatShortDate(to)}`
          : 'all dates';

  return `${grouped}, ${when}`;
}

/**
 * One line describing a tool call, e.g. "Checked Food & dining, 1–31 Oct 2026 · 3 transactions".
 *
 * This is the M3 tool call made visible. The server streams a tool part
 * through several states, and useChat updates the same part in place:
 *
 *   input-streaming    the model is still writing the arguments
 *   input-available    the arguments are complete; our server is running the tool
 *   output-available   the tool returned; `output` is what our function produced
 *   output-error       the tool did not run (bad arguments, unknown tool)
 */
function toolStatusText(part: MessagePart, isStreaming: boolean): string | null {
  if (!isToolUIPart(part)) return null;

  // The request ended (Stop, or a broken connection) while this call was still
  // in progress. Its state will never change again, so "Checking…" would be a lie.
  const unfinished = part.state === 'input-streaming' || part.state === 'input-available';
  if (unfinished && !isStreaming) return 'Stopped before the check finished';

  const status = TOOL_STATUS[getToolName(part)];
  if (status === undefined) return 'Checking…';

  switch (part.state) {
    case 'input-streaming':
      return 'Working out what to check…';
    case 'input-available':
      return status.running(part.input);
    case 'output-available':
      return status.done(part.input, part.output);
    case 'output-error':
      return 'Could not check that: the request was not valid';
    default:
      return null;
  }
}

/**
 * The tool activity for one answer, as a row the user can open and close.
 *
 * Closed (the default) it is one line: the live status while the request runs
 * ("Checking Transport, 1–31 Oct 2026…"), then a count once it is done
 * ("Checked your account · 2 lookups"). Open, it lists every call.
 *
 * Why collapsed by default: most people want the answer, not the working. But
 * the working has to be one tap away, because it is the evidence for the
 * answer: which category and dates were actually looked up, how many
 * transactions were behind a total, and what price was checked.
 *
 * The open/closed state is ordinary component state, kept per message. It is
 * not part of the conversation and is never sent to the server.
 */
function ToolActivity({ lines, isStreaming }: { lines: string[]; isStreaming: boolean }) {
  const [open, setOpen] = useState(false);

  const summary = isStreaming
    ? // While running, the newest line is the most useful thing to show.
      (lines[lines.length - 1] ?? '')
    : // "Account", not "transactions": since P1 a lookup may be the balance or bills.
      `Checked your account · ${plural(lines.length, 'lookup')}`;

  return (
    <View style={styles.toolActivity}>
      <Pressable
        onPress={() => setOpen((current) => !current)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${summary}. ${open ? 'Hide' : 'Show'} details`}
        style={styles.toolSummary}>
        {/* One "›" character, turned a quarter turn when open. The triangle
            glyphs (▸ ▾) come out tiny in the system font; this one scales. */}
        <ThemedText
          themeColor="textSecondary"
          style={[styles.chevron, open && styles.chevronOpen]}>
          ›
        </ThemedText>
        <ThemedText type="caption" themeColor="textSecondary" style={styles.toolSummaryText}>
          {summary}
        </ThemedText>
      </Pressable>

      {open &&
        lines.map((line, index) => (
          // Parts are only ever appended, so the index is a stable key here.
          <ThemedText key={index} type="caption" themeColor="textSecondary" style={styles.toolLine}>
            {line}
          </ThemedText>
        ))}
    </View>
  );
}

/**
 * The suggested next questions for a message, or none.
 *
 * They arrive as one extra part on the message, after the text
 * ({ type: "data-follow-ups", data: { questions } }). The server builds each
 * question from a fixed template; the model only picked which templates fit.
 * The part is still parsed here, like anything else that crossed the network.
 */
function followUpsOf(message: UIMessage): string[] {
  for (const part of message.parts) {
    if (part.type !== FOLLOW_UPS_PART_TYPE || !('data' in part)) continue;
    const parsed = FollowUpsDataSchema.safeParse(part.data);
    if (parsed.success) return parsed.data.questions;
  }
  return [];
}

/**
 * One message in the conversation.
 *
 * A UIMessage is not a string. It has a `role` and a list of `parts`, in the
 * order the server streamed them: for an answer that used a tool, that is a
 * step marker, a tool part, another step marker, then a text part. While the
 * answer streams, useChat keeps replacing this message with a longer version of
 * itself, so this component simply re-renders with more in it each time.
 *
 * `isStreaming` is true only for the newest message while its request is still
 * in flight. It decides what an empty message means: "still working" or
 * "finished with nothing to show".
 *
 * `onFollowUp` is passed only for the newest answer once it has finished. It
 * is what makes the follow-up chips appear: an older answer's suggestions are
 * stale, and a chip pressed mid-answer would start a second request.
 */
export function ChatMessage({
  message,
  isStreaming,
  onFollowUp,
}: {
  message: UIMessage;
  isStreaming: boolean;
  onFollowUp?: (question: string) => void;
}) {
  const theme = useTheme();
  const isUser = message.role === 'user';

  const text = message.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('');
  const toolLines = message.parts.flatMap((part) => toolStatusText(part, isStreaming) ?? []);
  // Drawn only for an assistant message that has its answer: rows that appear
  // before the sentence they support would push it down the screen as it streams.
  const showEvidence = !isUser && text !== '';
  const queries = showEvidence ? queryEvidenceOf(message) : [];
  const bills = showEvidence ? billsEvidenceOf(message) : [];
  const followUps = onFollowUp === undefined ? [] : followUpsOf(message);

  if (isUser) {
    return (
      <View style={[styles.row, styles.rowUser]}>
        <View style={[styles.bubble, { backgroundColor: theme.tint }]}>
          <ThemedText style={{ color: theme.background }} selectable>
            {text}
          </ThemedText>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.assistant}>
      {toolLines.length > 0 && <ToolActivity lines={toolLines} isStreaming={isStreaming} />}

      {text !== '' ? (
        <View style={[styles.row, styles.rowAssistant]}>
          <View style={[styles.bubble, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText selectable>{text}</ThemedText>
          </View>
        </View>
      ) : isStreaming ? (
        // No text yet. If a tool line is showing, that already says what is
        // happening; otherwise the model is still deciding what to do.
        toolLines.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            Thinking…
          </ThemedText>
        )
      ) : (
        // The request is over and there is no text. The server adds a fallback
        // sentence in that case, so this is only reached if the user pressed
        // Stop early or the stream broke off.
        toolLines.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            No answer came back.
          </ThemedText>
        )
      )}

      {/* P1 batch 5. What was looked up, the period, and the transactions
          behind the answer: from the tool result (server data), not from the
          model's sentence. */}
      <AnswerEvidence queries={queries} bills={bills} />

      {followUps.length > 0 && (
        <View style={styles.followUps}>
          {followUps.map((question) => (
            <Pressable
              key={question}
              // A tap sends the question as the next message, exactly as if it
              // had been typed: same route, same checks on the server.
              onPress={() => onFollowUp?.(question)}
              accessibilityRole="button"
              accessibilityLabel={`Ask: ${question}`}>
              <ThemedView type="backgroundElement" style={styles.followUp}>
                <ThemedText type="small" themeColor="tint">
                  {question}
                </ThemedText>
              </ThemedView>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  assistant: {
    gap: Spacing.one,
  },
  toolActivity: {
    gap: Spacing.half,
    paddingHorizontal: Spacing.one,
  },
  toolSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  chevron: {
    width: 16,
    fontSize: 22,
    lineHeight: 22,
    fontWeight: 700,
    textAlign: 'center',
  },
  chevronOpen: {
    transform: [{ rotate: '90deg' }],
  },
  toolSummaryText: {
    flexShrink: 1,
  },
  toolLine: {
    // Lined up with the summary text, past the chevron (16 wide + 4 gap).
    paddingLeft: 16 + Spacing.one,
  },
  followUps: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    paddingTop: Spacing.one,
  },
  followUp: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.four,
  },
  row: {
    flexDirection: 'row',
  },
  rowUser: {
    justifyContent: 'flex-end',
  },
  rowAssistant: {
    justifyContent: 'flex-start',
  },
  bubble: {
    maxWidth: '85%',
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
  },
});
