import { CATEGORY_LABELS, type Category } from '@spending-assistant/shared';
import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDateRange } from '@/lib/date';

import { ThemedText } from './themed-text';

type MessagePart = UIMessage['parts'][number];

/**
 * One line describing a tool call, e.g. "Checked Food & dining, 1–31 Oct 2026 · 3 transactions".
 *
 * This is the M3 tool call made visible. The server streams a tool part
 * through several states, and useChat updates the same part in place:
 *
 *   input-streaming    the model is still writing the arguments
 *   input-available    the arguments are complete; our server is running the tool
 *   output-available   the tool returned; `output` is what getSpending() produced
 *   output-error       the tool did not run (bad arguments, unknown tool)
 *
 * Everything shown here comes from the tool's arguments and result, which our
 * code produced or validated. None of it is the model's wording, so the user
 * can check the model's sentence against it.
 *
 * `input` and `output` are typed `unknown`: they arrive over the network, so we
 * check each field before using it instead of trusting the shape.
 */
function toolStatusText(part: MessagePart, isStreaming: boolean): string | null {
  if (!isToolUIPart(part)) return null;

  // The request ended (Stop, or a broken connection) while this call was still
  // in progress. Its state will never change again, so "Checking…" would be a lie.
  const unfinished = part.state === 'input-streaming' || part.state === 'input-available';
  if (unfinished && !isStreaming) return 'Stopped before the check finished';

  if (getToolName(part) !== 'get_spending') return 'Checking…';

  const input: unknown = part.input;
  const subject =
    typeof input === 'object' &&
    input !== null &&
    'category' in input &&
    'from' in input &&
    'to' in input &&
    typeof input.category === 'string' &&
    typeof input.from === 'string' &&
    typeof input.to === 'string' &&
    input.category in CATEGORY_LABELS
      ? `${CATEGORY_LABELS[input.category as Category]}, ${formatDateRange(input.from, input.to)}`
      : null;

  switch (part.state) {
    case 'input-streaming':
      return 'Working out what to check…';
    case 'input-available':
      return subject === null ? 'Checking your transactions…' : `Checking ${subject}…`;
    case 'output-available': {
      const output: unknown = part.output;
      const count =
        typeof output === 'object' &&
        output !== null &&
        'transactionCount' in output &&
        typeof output.transactionCount === 'number'
          ? output.transactionCount
          : null;
      const counted = count === null ? '' : ` · ${count} transaction${count === 1 ? '' : 's'}`;
      return subject === null ? `Checked your transactions${counted}` : `Checked ${subject}${counted}`;
    }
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
 * ("Checked your transactions · 2 lookups"). Open, it lists every call.
 *
 * Why collapsed by default: most people want the answer, not the working. But
 * the working has to be one tap away, because it is the evidence for the
 * answer: which category and dates were actually looked up, and how many
 * transactions were behind the total.
 *
 * The open/closed state is ordinary component state, kept per message. It is
 * not part of the conversation and is never sent to the server.
 */
function ToolActivity({ lines, isStreaming }: { lines: string[]; isStreaming: boolean }) {
  const [open, setOpen] = useState(false);

  const summary = isStreaming
    ? // While running, the newest line is the most useful thing to show.
      (lines[lines.length - 1] ?? '')
    : `Checked your transactions · ${lines.length} lookup${lines.length === 1 ? '' : 's'}`;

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
 */
export function ChatMessage({ message, isStreaming }: { message: UIMessage; isStreaming: boolean }) {
  const theme = useTheme();
  const isUser = message.role === 'user';

  const text = message.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('');
  const toolLines = message.parts.flatMap((part) => toolStatusText(part, isStreaming) ?? []);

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
