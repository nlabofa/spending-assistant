import { StyleSheet, View } from 'react-native';

import type { Transaction } from '@spending-assistant/shared';

import { Spacing } from '@/constants/theme';
import { formatWatDateTime } from '@/lib/date';
import { formatNaira } from '@/lib/money';

import { CategoryChip } from './category-chip';
import { ThemedText } from './themed-text';

export function TransactionRow({ transaction }: { transaction: Transaction }) {
  const isCredit = transaction.direction === 'credit';

  return (
    <View style={styles.row}>
      <View style={styles.left}>
        <ThemedText numberOfLines={1}>{transaction.merchant ?? transaction.narration}</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">
          {formatWatDateTime(transaction.date)} · {isCredit ? 'Credit' : 'Debit'}
        </ThemedText>
        <CategoryChip category={transaction.category} />
      </View>
      <ThemedText type="smallBold" themeColor={isCredit ? 'positive' : 'text'}>
        {isCredit ? '+' : '−'}
        {formatNaira(transaction.amountKobo)}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
  },
  left: {
    flex: 1,
    gap: Spacing.one,
  },
});
