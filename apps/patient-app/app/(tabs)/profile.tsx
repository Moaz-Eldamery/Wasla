import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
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
import { ScreenHeader } from '../../components/ScreenHeader';
import {
  ApiClientError,
  getPatientProfile,
  requestPatientPhoneChange,
  updatePatientProfile,
  verifyPatientPhoneChange,
  type PatientProfile,
  type PatientProfileUpdate,
} from '../../lib/api';
import { isRtlLanguage, translateErrorCode, useTranslation } from '../../translations/i18n';

export default function ProfileScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const rtl = isRtlLanguage();
  const [profile, setProfile] = useState<PatientProfile | null>(null);
  const [name, setName] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [simulatedCode, setSimulatedCode] = useState<string | null>(null);
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadProfile = useCallback(async () => {
    setErrorMessage(null);
    setLoading(true);
    try {
      const current = await getPatientProfile();
      setProfile(current);
      setName(current.name);
      setEmergencyContactName(current.emergencyContactName ?? '');
      setEmergencyContactPhone(current.emergencyContactPhone ?? '');
    } catch (error) {
      setErrorMessage(
        translateErrorCode(error instanceof ApiClientError ? error.code : 'INTERNAL'),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const saveProfile = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    if (Boolean(emergencyContactName.trim()) !== Boolean(emergencyContactPhone.trim())) {
      setErrorMessage(translateErrorCode('VALIDATION_FAILED'));
      return;
    }
    setSaving(true);
    try {
      const input: PatientProfileUpdate = {
        name: name.trim(),
        emergencyContactName: emergencyContactName.trim() || null,
        emergencyContactPhone: emergencyContactPhone.trim() || null,
      };
      const updated = await updatePatientProfile(input);
      setProfile(updated);
      setName(updated.name);
      setSuccessMessage(t('profile.saved'));
    } catch (error) {
      setErrorMessage(
        translateErrorCode(error instanceof ApiClientError ? error.code : 'INTERNAL'),
      );
    } finally {
      setSaving(false);
    }
  };

  const startPhoneChange = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setSaving(true);
    try {
      const result = await requestPatientPhoneChange(newPhone.trim());
      setSimulatedCode(result.simulatedCode ?? null);
      setPhoneCodeSent(true);
      setSuccessMessage(t('profile.phoneCodeSent'));
    } catch (error) {
      setErrorMessage(
        translateErrorCode(error instanceof ApiClientError ? error.code : 'INTERNAL'),
      );
    } finally {
      setSaving(false);
    }
  };

  const verifyPhoneChange = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setSaving(true);
    try {
      const updated = await verifyPatientPhoneChange(newPhone.trim(), phoneCode.trim());
      setProfile(updated);
      setNewPhone('');
      setPhoneCode('');
      setPhoneCodeSent(false);
      setSimulatedCode(null);
      setSuccessMessage(t('profile.phoneChanged'));
    } catch (error) {
      setErrorMessage(
        translateErrorCode(error instanceof ApiClientError ? error.code : 'INTERNAL'),
      );
    } finally {
      setSaving(false);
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
      <ScreenHeader title={t('profile.screenTitle')} showProfileLink={false} />

      {errorMessage ? (
        <View
          style={styles.errorBox}
          accessibilityLiveRegion="polite"
          testID="profile-error"
        >
          <Text
            style={[styles.errorText, rtl && styles.textRtl]}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            {errorMessage}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.retry')}
            testID="profile-retry"
            onPress={() => void loadProfile()}
            style={styles.retryButton}
          >
            <Text style={styles.retryText}>{t('common.retry')}</Text>
          </Pressable>
        </View>
      ) : null}
      {successMessage ? (
        <Text
          style={[styles.successText, rtl && styles.textRtl]}
          accessibilityLiveRegion="polite"
          testID="profile-success"
        >
          {successMessage}
        </Text>
      ) : null}

      {loading && !profile ? (
        <ActivityIndicator
          accessibilityLabel={t('common.loading')}
          testID="profile-loading"
        />
      ) : profile ? (
        <View style={styles.card} testID="profile-details">
          <View style={styles.field}>
            <Text style={[styles.label, rtl && styles.textRtl]}>{t('profile.nameLabel')}</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              accessibilityLabel={t('profile.nameLabel')}
              testID="profile-name"
              maxLength={100}
              style={[styles.input, rtl && styles.textRtl]}
            />
          </View>
          <View style={styles.field}>
            <Text style={[styles.label, rtl && styles.textRtl]}>{t('profile.phoneLabel')}</Text>
            <Text style={[styles.value, rtl && styles.textRtl]} testID="profile-phone">
              {profile.phone}
            </Text>
          </View>
          <View style={styles.field}>
            <Text style={[styles.label, rtl && styles.textRtl]}>
              {t('profile.emergencyContactNameLabel')}
            </Text>
            <TextInput
              value={emergencyContactName}
              onChangeText={setEmergencyContactName}
              accessibilityLabel={t('profile.emergencyContactNameLabel')}
              testID="profile-emergency-name"
              maxLength={100}
              style={[styles.input, rtl && styles.textRtl]}
            />
          </View>
          <View style={styles.field}>
            <Text style={[styles.label, rtl && styles.textRtl]}>
              {t('profile.emergencyContactPhoneLabel')}
            </Text>
            <TextInput
              value={emergencyContactPhone}
              onChangeText={setEmergencyContactPhone}
              accessibilityLabel={t('profile.emergencyContactPhoneLabel')}
              testID="profile-emergency-phone"
              keyboardType="phone-pad"
              style={[styles.input, rtl && styles.textRtl]}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: saving }}
            disabled={saving}
            onPress={() => void saveProfile()}
            testID="profile-save"
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>{t('profile.saveButton')}</Text>
          </Pressable>

          <View style={styles.divider} />
          <Text style={[styles.sectionTitle, rtl && styles.textRtl]}>
            {t('profile.changePhoneTitle')}
          </Text>
          <TextInput
            value={newPhone}
            onChangeText={setNewPhone}
            accessibilityLabel={t('profile.newPhoneLabel')}
            placeholder={t('auth.phonePlaceholder')}
            keyboardType="phone-pad"
            style={[styles.input, rtl && styles.textRtl]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: saving }}
            disabled={saving}
            onPress={() => void startPhoneChange()}
            testID="profile-send-phone-code"
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>{t('profile.sendPhoneCode')}</Text>
          </Pressable>
          {phoneCodeSent ? (
            <>
              {simulatedCode ? (
                <Text
                  style={[styles.readOnlyNote, rtl && styles.textRtl]}
                  accessibilityLiveRegion="polite"
                  testID="profile-simulated-code"
                >
                  {t('auth.simulatedCodeHint', { code: simulatedCode })}
                </Text>
              ) : null}
              <TextInput
                value={phoneCode}
                onChangeText={setPhoneCode}
                accessibilityLabel={t('auth.codeLabel')}
                keyboardType="number-pad"
                maxLength={6}
                style={[styles.input, rtl && styles.textRtl]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: saving }}
                disabled={saving}
                onPress={() => void verifyPhoneChange()}
                testID="profile-verify-phone-code"
                style={styles.primaryButton}
              >
                <Text style={styles.primaryButtonText}>{t('profile.verifyPhoneButton')}</Text>
              </Pressable>
            </>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/(auth)/forgot-password')}
            testID="profile-password-reset"
            style={styles.linkButton}
          >
            <Text style={styles.linkText}>{t('profile.forgotPasswordLink')}</Text>
          </Pressable>
        </View>
      ) : null}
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
    gap: 20,
    padding: 16,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
  },
  field: {
    gap: 6,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#334155',
  },
  value: {
    fontSize: 16,
    color: '#0F172A',
  },
  readOnlyNote: {
    fontSize: 14,
    lineHeight: 20,
    color: '#475569',
  },
  divider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 8,
  },
  successText: {
    fontSize: 14,
    color: '#166534',
    marginBottom: 12,
  },
  primaryButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: '#0B5CAB',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFFFFF',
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
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0B5CAB',
  },
  linkButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
  },
  linkText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0B5CAB',
  },
  errorBox: {
    gap: 10,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#F5B5B5',
    borderRadius: 10,
    backgroundColor: '#FDECEC',
  },
  errorText: {
    fontSize: 14,
    color: '#B42318',
  },
  retryButton: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
  },
  retryText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0B5CAB',
  },
});
