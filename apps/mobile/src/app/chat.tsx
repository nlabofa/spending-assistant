import { useChat } from '@ai-sdk/react';
import { MAX_QUESTION_LENGTH } from '@spending-assistant/shared';
import { type ComponentRef, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ChatMessage } from '@/components/chat-message';
import { ServerStatus } from '@/components/server-status';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useServerHealth } from '@/hooks/use-server-health';
import { useTheme } from '@/hooks/use-theme';
import { chatTransport } from '@/lib/chat-transport';

// Questions the one tool we have (get_spending) can answer.
const SUGGESTED_PROMPTS = [
  'How much did I spend on food in October?',
  'Transport spending in November?',
  'Compare my groceries in October and November',
];

/**
 * M4: the chat screen.
 *
 * useChat owns the conversation. It gives us:
 *   - messages     every message so far, updated many times a second while an
 *                  answer streams in
 *   - sendMessage  adds the user's message, POSTs the whole conversation to the
 *                  server, and feeds the reply stream into `messages`
 *   - status       where the current request is:
 *                    ready      nothing in flight
 *                    submitted  request sent, no reply chunk yet
 *                    streaming  chunks are arriving
 *                    error      the request failed
 *   - error        what went wrong, when status is "error"
 *
 * The conversation lives only in this component's memory: the server stores
 * nothing, and it is gone when the app restarts.
 */
export default function ChatScreen() {
  const theme = useTheme();
  const { health, recheck } = useServerHealth();
  const [input, setInput] = useState('');
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const { messages, sendMessage, status, error } = useChat({ transport: chatTransport });

  // One question at a time: a second request would race the first one's stream.
  const busy = status === 'submitted' || status === 'streaming';
  const canSend = !busy && input.trim() !== '';

  const send = (text: string) => {
    const question = text.trim();
    if (busy || question === '') return;
    setInput('');
    // Not awaited: sendMessage resolves when the whole answer has streamed, and
    // the UI updates through `messages` and `status` in the meantime.
    void sendMessage({ text: question });
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        {/* Moves the input above the keyboard instead of letting it be covered. */}
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView
            ref={scrollRef}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            // Follow the answer as it grows: every new chunk makes the content
            // taller, and this keeps the newest text in view.
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}>
            <ThemedText type="title">Chat</ThemedText>
            <ServerStatus health={health} onRetry={recheck} />

            {messages.length === 0 && (
              <>
                <ThemedText type="small" themeColor="textSecondary">
                  Ask about your spending. Totals are worked out in code on the server, not by the
                  model.
                </ThemedText>
                <View style={styles.chips}>
                  {SUGGESTED_PROMPTS.map((prompt) => (
                    <Pressable key={prompt} onPress={() => send(prompt)} accessibilityRole="button">
                      <ThemedView type="backgroundElement" style={styles.chip}>
                        <ThemedText type="small">{prompt}</ThemedText>
                      </ThemedView>
                    </Pressable>
                  ))}
                </View>
              </>
            )}

            {messages.map((message) => (
              <ChatMessage key={message.id} message={message} />
            ))}

            {/* Between sending and the first chunk there is no assistant message yet. */}
            {status === 'submitted' && (
              <ThemedText type="small" themeColor="textSecondary">
                Thinking…
              </ThemedText>
            )}

            {/* Minimal for now. Retry, stop and friendlier messages are M4 step 6. */}
            {error !== undefined && (
              <ThemedText type="small" themeColor="danger">
                Could not get an answer. Check the server status above and try again.
              </ThemedText>
            )}
          </ScrollView>

          <View style={styles.inputRow}>
            <TextInput
              value={input}
              onChangeText={setInput}
              onSubmitEditing={() => send(input)}
              // The same limit the server enforces, so the user finds out while
              // typing, not from a 400.
              maxLength={MAX_QUESTION_LENGTH}
              placeholder="Ask about your spending"
              placeholderTextColor={theme.textSecondary}
              returnKeyType="send"
              submitBehavior="submit"
              style={[styles.input, { backgroundColor: theme.backgroundElement, color: theme.text }]}
            />
            <Pressable
              onPress={() => send(input)}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel="Send"
              style={[
                styles.sendButton,
                { backgroundColor: theme.tint, opacity: canSend ? 1 : 0.4 },
              ]}>
              <ThemedText type="smallBold" style={{ color: theme.background }}>
                Send
              </ThemedText>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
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
  flex: {
    flex: 1,
  },
  content: {
    padding: Spacing.three,
    gap: Spacing.three,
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
    paddingBottom: BottomTabInset + Spacing.two,
  },
  input: {
    flex: 1,
    height: 48,
    borderRadius: Spacing.four,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  sendButton: {
    height: 48,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
