import { StyleSheet } from 'react-native';

import { CATEGORY_LABELS, type Category } from '@spending-assistant/shared';

import { Spacing } from '@/constants/theme';

import { ThemedText } from './themed-text';
import { ThemedView } from './themed-view';

export function CategoryChip({ category }: { category: Category | null }) {
  return (
    <ThemedView type="backgroundElement" style={styles.chip}>
      <ThemedText type="caption" themeColor="textSecondary">
        {category === null ? 'Uncategorised' : CATEGORY_LABELS[category]}
      </ThemedText>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    paddingVertical: Spacing.half,
    paddingHorizontal: Spacing.two,
    borderRadius: Spacing.three,
  },
});
