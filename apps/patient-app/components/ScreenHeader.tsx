import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { logout } from '../lib/api';
import { getAppLanguage, isRtlLanguage, toggleAppLanguage, useTranslation } from '../translations/i18n';

interface ScreenHeaderProps {
  title: string;
  /** A smaller line under the title, for example the patient's name. */
  subtitle?: string;
  showProfileLink?: boolean;
}

/** The header every tab shares: the screen title, the language switch and logout. */
export function ScreenHeader({ title, subtitle, showProfileLink = true }: ScreenHeaderProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const rtl = isRtlLanguage(getAppLanguage());

  const handleLogout = async () => {
    await logout();
    router.replace('/(auth)/login');
  };

  return (
    <View style={[styles.header, rtl ? styles.rowReverse : styles.row]}>
      <View style={styles.titleBlock}>
        <Text style={[styles.title, rtl && styles.textRtl]} accessibilityRole="header">
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.subtitle, rtl && styles.textRtl]} testID="screen-header-subtitle">
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={[styles.actions, rtl ? styles.rowReverse : styles.row]}>
        {showProfileLink ? (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t('profile.openProfileHint')}
            testID="profile-link-button"
            onPress={() => router.push('/(tabs)/profile')}
            style={styles.profileButton}
          >
            <Text style={styles.profileButtonText}>{t('profile.openProfile')}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          testID="language-toggle-button"
          onPress={() => void toggleAppLanguage()}
          style={styles.langButton}
        >
          <Text style={styles.langButtonText}>{t('common.languageToggle')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          testID="logout-button"
          onPress={() => void handleLogout()}
          style={styles.logoutButton}
        >
          <Text style={styles.logoutButtonText}>{t('common.logout')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 16,
  },
  row: { flexDirection: 'row' },
  rowReverse: { flexDirection: 'row-reverse' },
  textRtl: {
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  titleBlock: {
    flexShrink: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: '#0B5CAB',
  },
  subtitle: {
    fontSize: 14,
    color: '#475569',
    marginTop: 2,
  },
  actions: {
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  profileButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: '#E3EEF9',
    borderRadius: 8,
  },
  profileButtonText: {
    color: '#0B5CAB',
    fontWeight: '600',
    fontSize: 13,
  },
  langButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: '#E3EEF9',
    borderRadius: 8,
  },
  langButtonText: {
    color: '#0B5CAB',
    fontWeight: '600',
    fontSize: 13,
  },
  logoutButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: '#FEE2E2',
    borderRadius: 8,
  },
  logoutButtonText: {
    color: '#B91C1C',
    fontWeight: '600',
    fontSize: 13,
  },
});
