import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../components/ScreenHeader';
import { ApiClientError, checkSymptoms, type SymptomCheck, type SymptomTurn } from '../../lib/api';
import {
  getAppLanguage,
  isRtlLanguage,
  pickLocalized,
  translateErrorCode,
  useTranslation,
} from '../../translations/i18n';

/** Egypt's ambulance number. */
const EMERGENCY_NUMBER = '123';
const MAX_LENGTH = 1000;
/** The server accepts at most this many earlier messages. */
const MAX_HISTORY = 12;

type Turn =
  | { id: number; kind: 'question'; text: string }
  | { id: number; kind: 'answer'; result: SymptomCheck }
  | { id: number; kind: 'error'; text: string };

/** What the assistant said, as the patient read it: its own words, or the fixed text. */
const shownText = (result: SymptomCheck, lang: ReturnType<typeof getAppLanguage>) =>
  result.reply ?? pickLocalized(result.message, lang);

/**
 * The symptom checker (KAN-46, KAN-49). The patient describes symptoms, the
 * assistant may ask a few follow-up questions, then says which department to
 * book, or to get help now. Urgent descriptions are caught by a fixed list on
 * the server even when the AI is down. Every answer says it isn't medical
 * advice. The conversation lives only on this screen (and is sent with each
 * message): nothing is saved on the phone or on the server.
 */
export default function AssistantScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const lang = getAppLanguage();
  const rtl = isRtlLanguage(lang);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [sending, setSending] = useState(false);
  // The messages since the last final answer, sent with the next one.
  const [conversation, setConversation] = useState<SymptomTurn[]>([]);

  const callEmergency = () => void Linking.openURL(`tel:${EMERGENCY_NUMBER}`);

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    const id = Date.now();
    setTurns((all) => [...all, { id, kind: 'question', text }]);
    setDraft('');
    setSending(true);
    try {
      const result = await checkSymptoms(text, conversation);
      setTurns((all) => [...all, { id: id + 1, kind: 'answer', result }]);
      // A question continues the conversation; any other answer ends it.
      setConversation(
        result.outcome === 'ASK'
          ? [
              ...conversation,
              { role: 'patient' as const, text },
              { role: 'assistant' as const, text: shownText(result, lang) },
            ].slice(-MAX_HISTORY)
          : [],
      );
    } catch (err) {
      const message =
        err instanceof ApiClientError && err.code === 'AI_UNAVAILABLE'
          ? t('assistant.unavailable', { number: EMERGENCY_NUMBER })
          : err instanceof ApiClientError
            ? translateErrorCode(err.code)
            : t('errors.INTERNAL');
      setTurns((all) => [...all, { id: id + 1, kind: 'error', text: message }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { paddingTop: insets.top + 16 }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.padded}>
        <ScreenHeader title={t('assistant.screenTitle')} />

        <Pressable
          accessibilityRole="button"
          accessibilityHint={t('assistant.emergencyHint')}
          testID="assistant-emergency"
          onPress={callEmergency}
          style={[styles.emergency, rtl ? styles.rowReverse : styles.row]}
        >
          <Text style={styles.emergencyIcon} accessible={false}>
            ⚠
          </Text>
          <Text style={[styles.emergencyText, rtl && styles.textRtl]}>
            {t('assistant.emergencyBanner', { number: EMERGENCY_NUMBER })}
          </Text>
        </Pressable>
      </View>

      <ScrollView style={styles.chat} contentContainerStyle={[styles.padded, styles.thread]}>
        <View style={[styles.bubble, rtl ? styles.bubbleRtl : styles.bubbleLtr]} testID="assistant-greeting">
          <Text style={[styles.bubbleName, rtl && styles.textRtl]}>{t('assistant.name')}</Text>
          <Text style={[styles.bubbleText, rtl && styles.textRtl]}>{t('assistant.greeting')}</Text>
        </View>

        {turns.map((turn) =>
          turn.kind === 'question' ? (
            <View key={turn.id} style={[styles.mine, rtl ? styles.mineRtl : styles.mineLtr]}>
              <Text style={[styles.mineText, rtl && styles.textRtl]}>{turn.text}</Text>
            </View>
          ) : turn.kind === 'error' ? (
            <View
              key={turn.id}
              style={[styles.bubble, rtl ? styles.bubbleRtl : styles.bubbleLtr]}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              testID="assistant-error"
            >
              <Text style={[styles.bubbleText, rtl && styles.textRtl]}>{turn.text}</Text>
            </View>
          ) : (
            <Answer
              key={turn.id}
              result={turn.result}
              lang={lang}
              rtl={rtl}
              onCall={callEmergency}
              onBook={(departmentId) => router.push({ pathname: '/(tabs)/book', params: { departmentId } })}
            />
          ),
        )}
        {sending ? <ActivityIndicator style={styles.spinner} color="#0B5CAB" /> : null}
      </ScrollView>

      <View style={[styles.inputBar, { paddingBottom: 12 }, rtl ? styles.rowReverse : styles.row]}>
        <TextInput
          testID="assistant-input"
          value={draft}
          onChangeText={setDraft}
          editable={!sending}
          multiline
          maxLength={MAX_LENGTH}
          placeholder={t(conversation.length > 0 ? 'assistant.answerPlaceholder' : 'assistant.inputPlaceholder')}
          placeholderTextColor="#94A3B8"
          accessibilityLabel={t('assistant.inputLabel')}
          style={[styles.input, rtl && styles.textRtl]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('assistant.sendButton')}
          accessibilityState={{ disabled: sending || !draft.trim() }}
          testID="assistant-send"
          disabled={sending || !draft.trim()}
          onPress={() => void send()}
          style={[styles.sendButton, (sending || !draft.trim()) && styles.sendDisabled]}
        >
          <Text style={styles.sendText}>➤</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function Answer({
  result,
  lang,
  rtl,
  onCall,
  onBook,
}: {
  result: SymptomCheck;
  lang: ReturnType<typeof getAppLanguage>;
  rtl: boolean;
  onCall(): void;
  onBook(departmentId: string): void;
}) {
  const { t } = useTranslation();
  const urgent = result.outcome === 'URGENT';
  return (
    <View
      style={[styles.bubble, rtl ? styles.bubbleRtl : styles.bubbleLtr, urgent && styles.urgent]}
      testID={`assistant-answer-${result.outcome}`}
    >
      <Text style={[styles.bubbleName, rtl && styles.textRtl, urgent && styles.urgentText]}>
        {t('assistant.name')}
      </Text>
      {result.reply ? (
        <Text style={[styles.bubbleText, rtl && styles.textRtl]} testID="assistant-reply">
          {result.reply}
        </Text>
      ) : null}
      {/* A question shows the fixed one only when the assistant's own didn't pass the checks. */}
      {result.outcome !== 'ASK' || !result.reply ? (
        <Text
          style={[
            styles.bubbleText,
            rtl && styles.textRtl,
            urgent && styles.urgentText,
            result.reply ? styles.fixedAfterReply : null,
          ]}
        >
          {pickLocalized(result.message, lang)}
        </Text>
      ) : null}
      {urgent ? (
        <Pressable
          accessibilityRole="button"
          testID="assistant-call"
          onPress={onCall}
          style={styles.callButton}
        >
          <Text style={styles.actionText}>{t('assistant.call', { number: result.emergencyNumber })}</Text>
        </Pressable>
      ) : null}
      {result.outcome === 'SUGGESTED' && result.department ? (
        <Pressable
          accessibilityRole="button"
          testID="assistant-book"
          onPress={() => onBook(result.department!.id)}
          style={styles.bookButton}
        >
          <Text style={styles.actionText}>
            {t('assistant.book', { department: pickLocalized(result.department.name, lang) })}
          </Text>
        </Pressable>
      ) : null}
      {result.outcome === 'SUGGESTED' || result.outcome === 'UNSURE' || result.outcome === 'ASK' ? (
        <Text style={[styles.disclaimer, rtl && styles.textRtl]}>{t('assistant.notAdvice')}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F4F7FB' },
  padded: { paddingHorizontal: 16 },
  thread: { gap: 12, paddingBottom: 16 },
  row: { flexDirection: 'row' },
  rowReverse: { flexDirection: 'row-reverse' },
  textRtl: { textAlign: 'right', writingDirection: 'rtl' },
  emergency: {
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  emergencyIcon: { fontSize: 18, color: '#B91C1C' },
  emergencyText: { flex: 1, fontSize: 15, fontWeight: '700', color: '#B91C1C' },
  chat: { flex: 1, marginTop: 16 },
  fixedAfterReply: { marginTop: 8, fontSize: 14, color: '#475569' },
  bubble: {
    maxWidth: '88%',
    padding: 14,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  bubbleLtr: { alignSelf: 'flex-start', borderTopLeftRadius: 4 },
  bubbleRtl: { alignSelf: 'flex-end', borderTopRightRadius: 4 },
  bubbleName: { fontSize: 12, fontWeight: '700', color: '#0B5CAB' },
  bubbleText: { fontSize: 15, color: '#1E293B', lineHeight: 21 },
  urgent: { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' },
  urgentText: { color: '#991B1B' },
  mine: { maxWidth: '85%', padding: 12, borderRadius: 16, backgroundColor: '#0B5CAB' },
  mineLtr: { alignSelf: 'flex-end', borderTopRightRadius: 4 },
  mineRtl: { alignSelf: 'flex-start', borderTopLeftRadius: 4 },
  mineText: { color: '#FFFFFF', fontSize: 15, lineHeight: 21 },
  callButton: {
    minHeight: 44,
    borderRadius: 10,
    backgroundColor: '#B91C1C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bookButton: {
    minHeight: 44,
    borderRadius: 10,
    backgroundColor: '#0B5CAB',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  actionText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  disclaimer: { fontSize: 12, color: '#64748B' },
  spinner: { alignSelf: 'flex-start', marginTop: 4 },
  inputBar: {
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 22,
    backgroundColor: '#F1F5F9',
    color: '#1E293B',
    fontSize: 15,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0B5CAB',
  },
  sendDisabled: { backgroundColor: '#CBD5E1' },
  sendText: { fontSize: 18, color: '#FFFFFF' },
});
