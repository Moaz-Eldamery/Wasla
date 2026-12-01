import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../components/ScreenHeader';
import {
  ApiClientError,
  confirmPasswordReset,
  requestPasswordReset,
} from '../../lib/api';
import { isRtlLanguage, translateErrorCode, useTranslation } from '../../translations/i18n';

export default function ForgotPasswordScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const rtl = isRtlLanguage();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [requested, setRequested] = useState(false);
  const [simulatedCode, setSimulatedCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const requestCode = async () => {
    setErrorMessage(null);
    setBusy(true);
    try {
      const sent = await requestPasswordReset(phone.trim());
      setSimulatedCode(sent.simulatedCode ?? null);
      setRequested(true);
    } catch (error) {
      setErrorMessage(
        translateErrorCode(error instanceof ApiClientError ? error.code : 'INTERNAL'),
      );
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    setErrorMessage(null);
    if (password.length < 8) {
      setErrorMessage(translateErrorCode('VALIDATION_FAILED'));
      return;
    }
    setBusy(true);
    try {
      await confirmPasswordReset({ phone: phone.trim(), code: code.trim(), password });
      router.replace('/(auth)/login');
    } catch (error) {
      setErrorMessage(
        translateErrorCode(error instanceof ApiClientError ? error.code : 'INTERNAL'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={[
        styles.container,
        { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <ScreenHeader title={t('auth.forgotPasswordTitle')} showProfileLink={false} />
      <View style={styles.card}>
        <Text style={[styles.description, rtl && styles.textRtl]}>
          {t('auth.forgotPasswordDescription')}
        </Text>
        {errorMessage ? (
          <Text
            style={[styles.error, rtl && styles.textRtl]}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            testID="password-reset-error"
          >
            {errorMessage}
          </Text>
        ) : null}
        <Text style={[styles.label, rtl && styles.textRtl]}>{t('auth.phoneLabel')}</Text>
        <TextInput
          value={phone}
          onChangeText={setPhone}
          accessibilityLabel={t('auth.phoneLabel')}
          keyboardType="phone-pad"
          placeholder={t('auth.phonePlaceholder')}
          style={[styles.input, rtl && styles.textRtl]}
          testID="password-reset-phone"
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={() => void requestCode()}
          style={styles.secondaryButton}
          testID="password-reset-request"
        >
          <Text style={styles.secondaryText}>{t('auth.requestResetButton')}</Text>
        </Pressable>
        {requested ? (
          <>
            <Text
              style={[styles.notice, rtl && styles.textRtl]}
              accessibilityLiveRegion="polite"
              testID="password-reset-notice"
            >
              {t('auth.passwordResetRequested')}
            </Text>
            {simulatedCode ? (
              <Text
                style={[styles.notice, rtl && styles.textRtl]}
                accessibilityLiveRegion="polite"
                testID="password-reset-simulated-code"
              >
                {t('auth.simulatedCodeHint', { code: simulatedCode })}
              </Text>
            ) : null}
            <Text style={[styles.label, rtl && styles.textRtl]}>{t('auth.codeLabel')}</Text>
            <TextInput
              value={code}
              onChangeText={setCode}
              accessibilityLabel={t('auth.codeLabel')}
              keyboardType="number-pad"
              maxLength={6}
              style={[styles.input, rtl && styles.textRtl]}
              testID="password-reset-code"
            />
            <Text style={[styles.label, rtl && styles.textRtl]}>{t('auth.newPasswordLabel')}</Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              accessibilityLabel={t('auth.newPasswordLabel')}
              secureTextEntry
              maxLength={128}
              style={[styles.input, rtl && styles.textRtl]}
              testID="password-reset-password"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => void resetPassword()}
              style={styles.primaryButton}
              testID="password-reset-submit"
            >
              <Text style={styles.primaryText}>{t('auth.resetPasswordButton')}</Text>
            </Pressable>
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: 16,
    backgroundColor: '#F4F7FB',
  },
  textRtl: {
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  card: {
    gap: 12,
    padding: 16,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
  },
  description: {
    fontSize: 15,
    lineHeight: 22,
    color: '#475569',
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#334155',
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 16,
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
  },
  error: {
    color: '#B42318',
    fontSize: 14,
  },
  notice: {
    color: '#166534',
    fontSize: 14,
    lineHeight: 20,
  },
  primaryButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: '#0B5CAB',
  },
  primaryText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#0B5CAB',
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
  },
  secondaryText: {
    color: '#0B5CAB',
    fontSize: 15,
    fontWeight: '700',
  },
});
