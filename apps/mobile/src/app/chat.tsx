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
import { useKeyboardVisible } from '@/hooks/use-keyboard-visible';
import { useServerHealth } from '@/hooks/use-server-health';
import { useTheme } from '@/hooks/use-theme';
import { describeChatError } from '@/lib/chat-error';
import { chatTransport } from '@/lib/chat-transport';

// One question per kind of tool: a ranking across categories (the general
// query), affordability, and bills (all P1).
const SUGGESTED_PROMPTS = [
  'What did I spend the most on last month?',
  'Can I afford ₦85,000 shoes before payday?',
  'What bills are due before payday?',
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
 *   - stop         cancels the request in flight and keeps what has arrived
 *   - regenerate   sends the conversation again to get a new reply to the last
 *                  question (used for Retry)
 *
 * The conversation lives only in this component's memory: the server stores
 * nothing, and it is gone when the app restarts.
 */
export default function ChatScreen() {
  const theme = useTheme();
  const { health, recheck } = useServerHealth();
  const [input, setInput] = useState('');
  const keyboardVisible = useKeyboardVisible();

  // How far to lift the input row off the bottom of the screen.
  //   iOS: the screen's content runs underneath the tab bar, so always clear it.
  //   Android, keyboard closed: the native tab bar takes its own space below
  //     the screen, so no extra room is needed (adding it left an empty band).
  //   Android, keyboard open: the tab bar rides up on top of the keyboard and
  //     covers the bottom of the screen, so the input must clear it again.
  const inputBottomInset =
    Platform.OS === 'ios' || keyboardVisible ? BottomTabInset + Spacing.two : Spacing.two;
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const { messages, sendMessage, status, error, stop, regenerate, clearError } = useChat({
    transport: chatTransport,
  });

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

  const retry = () => {
    // Leave the "error" state first, then ask again for the last question.
    clearError();
    void regenerate();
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
                  Ask about your spending, balance and bills. Every figure is worked out in code on
                  the server, not by the model.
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

            {messages.map((message, index) => (
              <ChatMessage
                key={message.id}
                message={message}
                // Only the newest message can still be growing.
                isStreaming={busy && index === messages.length - 1}
                // Follow-up chips: only under the newest answer, and only once
                // nothing is in flight (see ChatMessage).
                onFollowUp={
                  !busy && error === undefined && index === messages.length - 1 && message.role === 'assistant'
                    ? send
                    : undefined
                }
              />
            ))}

            {/* Between sending and the first chunk there is no assistant message yet. */}
            {status === 'submitted' && (
              <ThemedText type="small" themeColor="textSecondary">
                Thinking…
              </ThemedText>
            )}

            {/* The three ways a request fails are told apart in lib/chat-error.ts. */}
            {error !== undefined && (
              <ThemedView type="backgroundElement" style={styles.errorCard}>
                <ThemedText type="small" themeColor="danger" style={styles.flex}>
                  {describeChatError(error)}
                </ThemedText>
                <Pressable onPress={retry} hitSlop={12} accessibilityRole="button">
                  <ThemedText type="smallBold" themeColor="tint">
                    Retry
                  </ThemedText>
                </Pressable>
              </ThemedView>
            )}
          </ScrollView>

          <View style={[styles.inputRow, { paddingBottom: inputBottomInset }]}>
            <TextInput
              value={input}
              onChangeText={setInput}
              onSubmitEditing={() => send(input)}
              // The same limit the server enforces, so the user finds out while
              // typing, not from a 400.
              maxLength={MAX_QUESTION_LENGTH}
              placeholder="Ask about your money"
              placeholderTextColor={theme.textSecondary}
              returnKeyType="send"
              submitBehavior="submit"
              style={[styles.input, { backgroundColor: theme.backgroundElement, color: theme.text }]}
            />
            {busy ? (
              // While an answer is on its way, the button cancels it. The
              // server sees the connection close; what already arrived stays.
              <Pressable
                onPress={() => void stop()}
                accessibilityRole="button"
                accessibilityLabel="Stop"
                style={[styles.sendButton, { backgroundColor: theme.backgroundSelected }]}>
                <ThemedText type="smallBold">Stop</ThemedText>
              </Pressable>
            ) : (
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
            )}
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
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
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
