import {
  BillsEvidenceSchema,
  CATEGORY_LABELS,
  QueryEvidenceSchema,
  type BillsEvidence,
  type Category,
  type ChatTransactionRow,
  type QueryEvidence,
} from '@spending-assistant/shared';
import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatWatDateTime } from '@/lib/date';

import { ThemedText } from './themed-text';

/** Rows shown before the user asks for the rest. A chat is not a statement. */
const ROWS_SHOWN_AT_FIRST = 3;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The evidence for one answer: every finished query_transactions result in
 * the message, checked against the shared schema.
 *
 * Where this comes from: the server streams each tool's RESULT to the app as
 * part of the message (the "tool-output-available" chunk). That is the output
 * of our own function, not text from the model. So everything drawn here (the
 * period, the count, each row and its amount) is the server's data, shown next
 * to the model's sentence so one can be checked against the other.
 *
 * A result that does not match the schema is skipped, never half-drawn.
 */
export function queryEvidenceOf(message: UIMessage): QueryEvidence[] {
  return message.parts.flatMap((part) => {
    if (!isToolUIPart(part) || getToolName(part) !== 'query_transactions') return [];
    if (part.state !== 'output-available') return [];
    const parsed = QueryEvidenceSchema.safeParse(part.output);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The same for get_upcoming_bills: which days were counted, and how many bills. */
export function billsEvidenceOf(message: UIMessage): BillsEvidence[] {
  return message.parts.flatMap((part) => {
    if (!isToolUIPart(part) || getToolName(part) !== 'get_upcoming_bills') return [];
    if (part.state !== 'output-available') return [];
    const parsed = BillsEvidenceSchema.safeParse(part.output);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * What a query looked at, in the server's words: the merchant or category
 * that was applied, or the direction when there was neither.
 *
 * This is the label to check the model's sentence against. On a real run,
 * asked about "fuel", the model looked up the Transport category and in one
 * run of three wrote "you spent ₦40,600.00 on fuel". The line under that
 * answer says "Transport".
 */
function subjectOf(applied: QueryEvidence['applied']): string {
  if (applied.merchant !== null) return applied.merchant;
  if (applied.categoryLabel !== null) return applied.categoryLabel;
  if (applied.direction === 'credit') return 'Money in';
  if (applied.direction === 'both') return 'Money in and out';
  return 'All spending';
}

/** One compact line per transaction: who, when, how much. */
function EvidenceRow({ row, isCredit }: { row: ChatTransactionRow; isCredit: boolean }) {
  // A transfer or a bank charge has no merchant name; its category is the next best label.
  const title =
    row.merchant ??
    (row.category !== null && row.category in CATEGORY_LABELS
      ? CATEGORY_LABELS[row.category as Category]
      : 'No merchant name');

  return (
    <View style={styles.row}>
      <View style={styles.rowLeft}>
        <ThemedText type="small" numberOfLines={1}>
          {title}
        </ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">
          {formatWatDateTime(row.date)}
        </ThemedText>
      </View>
      {/* The amount text is the server's (amountFormatted), the same string
          the model was given, so the row and the sentence cannot disagree
          because of formatting. */}
      <ThemedText type="smallBold" themeColor={isCredit ? 'positive' : 'text'}>
        {isCredit ? '+' : '−'}
        {row.amountFormatted}
      </ThemedText>
    </View>
  );
}

/**
 * One lookup's evidence: what it looked at and the period, then its transactions.
 *
 * The first line is always visible (it was added for q041 in the question
 * bank). Asked about "the last two weeks", the model used the right dates and
 * then answered "in the last two weeks, you spent…", so nothing on screen
 * said WHICH two weeks. Rules asking it to state the dates were followed in
 * some answers only (finding F21). The server already knows the period, so
 * the app shows it and no longer depends on the model's wording.
 */
function EvidenceBlock({ evidence }: { evidence: QueryEvidence }) {
  const theme = useTheme();
  const [showAll, setShowAll] = useState(false);

  const rows = evidence.transactions;
  const visible = showAll ? rows : rows.slice(0, ROWS_SHOWN_AT_FIRST);
  const hidden = rows.length - visible.length;
  const total = evidence.overall.transactionCount;

  return (
    <View style={styles.block}>
      <ThemedText type="caption" themeColor="textSecondary">
        {/* `period` is a finished phrase from the server: "18 November 2026 to 1 December 2026". */}
        {subjectOf(evidence.applied)} · {evidence.applied.period} · {plural(total, 'transaction')}
      </ThemedText>

      {visible.length > 0 && (
        <View style={[styles.rows, { borderColor: theme.backgroundSelected }]}>
          {visible.map((row) => (
            <EvidenceRow key={row.id} row={row} isCredit={evidence.applied.direction === 'credit'} />
          ))}
        </View>
      )}

      {(hidden > 0 || showAll) && rows.length > ROWS_SHOWN_AT_FIRST && (
        <Pressable
          onPress={() => setShowAll((current) => !current)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ expanded: showAll }}>
          <ThemedText type="caption" themeColor="tint">
            {showAll ? 'Show fewer' : `Show ${hidden} more`}
          </ThemedText>
        </Pressable>
      )}

      {/* The tool returns at most `limit` rows. Say so, or a list of 10 reads as "all of them". */}
      {showAll && evidence.transactionsTruncated && (
        <ThemedText type="caption" themeColor="textSecondary">
          Showing {rows.length} of {total}.
        </ThemedText>
      )}
    </View>
  );
}

/** Everything the server looked up for this answer, under the answer. */
export function AnswerEvidence({ queries, bills }: { queries: QueryEvidence[]; bills: BillsEvidence[] }) {
  if (queries.length === 0 && bills.length === 0) return null;
  return (
    <View style={styles.evidence}>
      {queries.map((item, index) => (
        // Parts are only ever appended, so the index is a stable key here.
        <EvidenceBlock key={index} evidence={item} />
      ))}
      {bills.map((item, index) => (
        // The window starts at the server's today, whatever date the user typed.
        <ThemedText key={index} type="caption" themeColor="textSecondary">
          Bills · {item.period} · {plural(item.billCount, 'bill')}
        </ThemedText>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  evidence: {
    gap: Spacing.two,
    paddingHorizontal: Spacing.one,
    maxWidth: '85%',
  },
  block: {
    gap: Spacing.one,
  },
  rows: {
    borderLeftWidth: 2,
    paddingLeft: Spacing.two,
    gap: Spacing.two,
    paddingVertical: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  rowLeft: {
    flex: 1,
  },
});
