import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiClientError, registerPatient } from '../../lib/api';
import {
  getAppLanguage,
  isRtlLanguage,
  toggleAppLanguage,
  translateErrorCode,
  useTranslation,
} from '../../translations/i18n';

export default function SignUpScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const lang = getAppLanguage();
  const rtl = isRtlLanguage(lang);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSignUp = async () => {
    setErrorMessage(null);
    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();

    if (trimmedName.length < 2 || !/^\+201[0-9]{9}$/.test(trimmedPhone) || password.length < 8) {
      setErrorMessage(translateErrorCode('VALIDATION_FAILED'));
      return;
    }

    setSubmitting(true);
    try {
      await registerPatient({
        name: trimmedName,
        phone: trimmedPhone,
        password,
      });
      router.push('/(auth)/verify-code');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(translateErrorCode(err.code));
      } else {
        setErrorMessage(translateErrorCode('INTERNAL'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={[
        styles.container,
        { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20 },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.topBar, rtl ? styles.rowReverse : styles.row]}>
        <Text style={styles.brand}>{t('appName')}</Text>
        <Pressable
          accessibilityRole="button"
          testID="language-toggle-button"
          onPress={() => void toggleAppLanguage()}
          style={styles.langButton}
        >
          <Text style={styles.langButtonText}>{t('common.languageToggle')}</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={[styles.title, rtl && styles.textRtl]} accessibilityRole="header">
          {t('auth.signUpTitle')}
        </Text>
        <Text style={[styles.subtitle, rtl && styles.textRtl]}>{t('auth.signUpSubtitle')}</Text>

        {errorMessage ? (
          <View
            style={styles.errorBox}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            testID="signup-error"
          >
            <Text style={[styles.errorText, rtl && styles.textRtl]}>{errorMessage}</Text>
          </View>
        ) : null}

        <Text style={[styles.label, rtl && styles.textRtl]}>{t('auth.nameLabel')}</Text>
        <TextInput
          testID="signup-name-input"
          accessibilityLabel={t('auth.nameLabel')}
          value={name}
          onChangeText={setName}
          placeholder={t('auth.namePlaceholder')}
          style={[styles.input, rtl && styles.textRtl]}
        />

        <Text style={[styles.label, rtl && styles.textRtl]}>{t('auth.phoneLabel')}</Text>
        <TextInput
          testID="signup-phone-input"
          accessibilityLabel={t('auth.phoneLabel')}
          value={phone}
          onChangeText={setPhone}
          placeholder={t('auth.phonePlaceholder')}
          keyboardType="phone-pad"
          autoCapitalize="none"
          style={[styles.input, rtl && styles.textRtl]}
        />

        <Text style={[styles.label, rtl && styles.textRtl]}>{t('auth.passwordLabel')}</Text>
        <TextInput
          testID="signup-password-input"
          accessibilityLabel={t('auth.passwordLabel')}
          value={password}
          onChangeText={setPassword}
          placeholder={t('auth.passwordPlaceholder')}
          secureTextEntry
          autoCapitalize="none"
          style={[styles.input, rtl && styles.textRtl]}
        />

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: submitting }}
          testID="signup-submit-button"
          onPress={() => void handleSignUp()}
          disabled={submitting}
          style={[styles.primaryButton, submitting && styles.disabledButton]}
        >
          {submitting ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.primaryButtonText}>{t('auth.signUpButton')}</Text>
          )}
        </Pressable>

        <View style={[styles.footerRow, rtl ? styles.rowReverse : styles.row]}>
          <Text style={styles.footerText}>{t('auth.haveAccountPrompt')}</Text>
          <Pressable
            accessibilityRole="button"
            testID="go-to-login-button"
            onPress={() => router.replace('/(auth)/login')}
            style={styles.linkButton}
          >
            <Text style={styles.linkText}>{t('auth.loginLink')}</Text>
          </Pressable>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    padding: 20,
    backgroundColor: '#F4F7FB',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
  },
  rowReverse: {
    flexDirection: 'row-reverse',
  },
  textRtl: {
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  topBar: {
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 24,
  },
  brand: {
    fontSize: 26,
    fontWeight: '700',
    color: '#0B5CAB',
  },
  langButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#E3EEF9',
    borderRadius: 8,
  },
  linkButton: {
    minHeight: 44,
    justifyContent: 'center',
  },
  langButtonText: {
    color: '#0B5CAB',
    fontWeight: '600',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 20,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: '#1A2530',
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 14,
    color: '#5A6878',
    marginBottom: 16,
  },
  errorBox: {
    backgroundColor: '#FDECEC',
    borderColor: '#F5B5B5',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  errorText: {
    color: '#B42318',
    fontSize: 14,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#2C3A4B',
    marginBottom: 6,
    marginTop: 8,
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    backgroundColor: '#FFFFFF',
    color: '#1A2530',
  },
  primaryButton: {
    backgroundColor: '#0B5CAB',
    borderRadius: 8,
    minHeight: 48,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 20,
  },
  disabledButton: {
    opacity: 0.6,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  footerRow: {
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    marginTop: 18,
  },
  footerText: {
    color: '#5A6878',
    fontSize: 14,
  },
  linkText: {
    color: '#0B5CAB',
    fontSize: 14,
    fontWeight: '600',
  },
});
