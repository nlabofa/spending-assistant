import type { UIMessage } from 'ai';
import { StyleSheet, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { ThemedText } from './themed-text';

/**
 * One chat bubble.
 *
 * A UIMessage is not a string. It has a `role` and a list of `parts`, in the
 * order the server streamed them: for an answer that used a tool, that is a
 * step marker, a tool part, another step marker, then a text part. While the
 * answer streams, useChat keeps replacing this message with a longer version of
 * itself, so this component simply re-renders with more text each time.
 *
 * For now only text parts are drawn. The tool part (what get_spending was asked
 * and what it returned) is already in `message.parts`; showing it as "Checking
 * your transactions…" is M4 step 5.
 */
export function ChatMessage({ message }: { message: UIMessage }) {
  const theme = useTheme();
  const isUser = message.role === 'user';

  const text = message.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('');

  return (
    <View style={[styles.row, isUser ? styles.rowUser : styles.rowAssistant]}>
      <View
        style={[
          styles.bubble,
          { backgroundColor: isUser ? theme.tint : theme.backgroundElement },
        ]}>
        {text === '' ? (
          // The assistant message exists as soon as the stream starts, before
          // any text has arrived (the model is still choosing or running a tool).
          <ThemedText type="small" themeColor="textSecondary">
            Thinking…
          </ThemedText>
        ) : (
          <ThemedText style={isUser ? { color: theme.background } : undefined} selectable>
            {text}
          </ThemedText>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
