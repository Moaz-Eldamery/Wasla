# Translations (patient app)

KAN-61 adds matching native-push opt-in/out, permission, availability and retry strings; public provider messages remain a fixed generic bilingual prompt on the server.

All text the app shows, in Arabic and English.

**Rule:** No hard-coded text in screens. Every key must exist in both files.

## Files

- `ar.json`: Arabic strings for every screen, status and error code.
- `en.json`: English strings for every screen, status and error code.
- KAN-38 adds matching inbox action/state/count keys in both languages, including Arabic plural forms. Notification titles and bodies are bilingual data supplied by the private inbox API.
- KAN-40 adds matching follow-up titles, due-day labels, oldest-linking explanation, booking/unavailable states and retry text. Doctor notes remain the patient-facing text written by the doctor.
- KAN-53 adds matching managed-profile, relationship, booking-target, cancellation/rescheduling and retry text. The scope text explicitly limits the feature to appointments for new profiles.
- `i18n.ts`: `i18next` setup, Arabic/English language switcher with right-to-left (`I18nManager`) support, `pickLocalized` for `{ ar, en }` backend fields, `formatCairoDateTime`, `getCairoDayKey`, `formatCairoShortDay` and `formatCairoTime` (`Africa/Cairo`), and `translateErrorCode`.

