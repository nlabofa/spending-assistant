import { Pressable, StyleSheet, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import type { ServerHealth } from '@/hooks/use-server-health';
import { useTheme } from '@/hooks/use-theme';
import { API_BASE_URL } from '@/lib/api';

import { ThemedText } from './themed-text';
import { ThemedView } from './themed-view';

const LABELS: Record<ServerHealth, string> = {
  checking: 'Server: checking…',
  connected: 'Server: connected',
  unreachable: 'Server: unreachable',
};

export function ServerStatus({ health, onRetry }: { health: ServerHealth; onRetry: () => void }) {
  const theme = useTheme();
  const dotColor =
    health === 'connected' ? theme.positive : health === 'unreachable' ? theme.danger : theme.warning;

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <View style={styles.line}>
        <View style={[styles.dot, { backgroundColor: dotColor }]} />
        <ThemedText type="smallBold" style={styles.label}>
          {LABELS[health]}
        </ThemedText>
        {health === 'unreachable' && (
          <Pressable onPress={onRetry} hitSlop={12} accessibilityRole="button">
            <ThemedText type="smallBold" themeColor="tint">
              Retry
            </ThemedText>
          </Pressable>
        )}
      </View>
      <ThemedText type="caption" themeColor="textSecondary">
        {API_BASE_URL}
      </ThemedText>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: Spacing.three,
    borderRadius: Spacing.three,
    gap: Spacing.one,
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  label: {
    flex: 1,
  },
});
