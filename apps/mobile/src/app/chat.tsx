import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ServerStatus } from '@/components/server-status';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useServerHealth } from '@/hooks/use-server-health';
import { useTheme } from '@/hooks/use-theme';

const SUGGESTED_PROMPTS = [
  'Food spend in October?',
  'Biggest expense this month?',
  'How much on transport last month?',
];

/**
 * M1: UI shell only. No LLM call happens anywhere yet. The health check proves
 * the phone can reach the server, which is what M3/M4 will build on.
 */
export default function ChatScreen() {
  const theme = useTheme();
  const { health, recheck } = useServerHealth();

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText type="title">Chat</ThemedText>
          <ServerStatus health={health} onRetry={recheck} />

          <ThemedView type="backgroundElement" style={styles.note}>
            <ThemedText type="smallBold">Chat arrives in M3/M4</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              You will be able to ask questions about your spending here. The answers will stream
              from the server, and the totals will come from code, not from the model.
            </ThemedText>
          </ThemedView>

          <View style={styles.chips}>
            {SUGGESTED_PROMPTS.map((prompt) => (
              <ThemedView key={prompt} type="backgroundElement" style={styles.chip}>
                <ThemedText type="small" themeColor="textSecondary">
                  {prompt}
                </ThemedText>
              </ThemedView>
            ))}
          </View>
        </ScrollView>

        <View style={styles.inputRow}>
          <TextInput
            editable={false}
            placeholder="Ask about your spending (coming in M3/M4)"
            placeholderTextColor={theme.textSecondary}
            style={[
              styles.input,
              { backgroundColor: theme.backgroundElement, color: theme.textSecondary },
            ]}
          />
        </View>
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
    padding: Spacing.three,
    gap: Spacing.three,
  },
  note: {
    padding: Spacing.three,
    borderRadius: Spacing.three,
    gap: Spacing.one,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.four,
  },
  inputRow: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
    paddingBottom: BottomTabInset + Spacing.two,
  },
  input: {
    height: 48,
    borderRadius: Spacing.four,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
});
