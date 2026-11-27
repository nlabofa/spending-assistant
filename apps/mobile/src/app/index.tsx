import { SectionList, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { Transaction } from '@spending-assistant/shared';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { TransactionRow } from '@/components/transaction-row';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useTransactions } from '@/hooks/use-transactions';
import { formatMonthHeading } from '@/lib/date';

type Section = { title: string; data: Transaction[] };

/** Newest first, grouped by month. ISO strings with one fixed offset sort correctly as text. */
function groupByMonth(transactions: Transaction[]): Section[] {
  const sorted = [...transactions].sort((a, b) => b.date.localeCompare(a.date));
  const sections: Section[] = [];
  for (const transaction of sorted) {
    const title = formatMonthHeading(transaction.date);
    const last = sections.at(-1);
    if (last?.title === title) last.data.push(transaction);
    else sections.push({ title, data: [transaction] });
  }
  return sections;
}

export default function TransactionsScreen() {
  const { transactions, source, refreshing, refresh } = useTransactions();
  const sections = groupByMonth(transactions);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <TransactionRow transaction={item} />}
          renderSectionHeader={({ section }) => (
            <ThemedView style={styles.sectionHeader}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                {section.title}
              </ThemedText>
            </ThemedView>
          )}
          ListHeaderComponent={
            <View style={styles.header}>
              <ThemedText type="title">Transactions</ThemedText>
              <ThemedText type="caption" themeColor="textSecondary">
                {transactions.length} fake transactions ·{' '}
                {source === 'server' ? 'from server' : 'bundled copy (server unreachable)'}
              </ThemedText>
            </View>
          }
          onRefresh={refresh}
          refreshing={refreshing}
          stickySectionHeadersEnabled
          contentContainerStyle={styles.content}
        />
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
  },
  safeArea: {
    flex: 1,
    width: '100%',
    maxWidth: MaxContentWidth,
  },
  content: {
    paddingHorizontal: Spacing.three,
    paddingBottom: BottomTabInset + Spacing.three,
  },
  header: {
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
    gap: Spacing.one,
  },
  sectionHeader: {
    paddingVertical: Spacing.two,
  },
});
