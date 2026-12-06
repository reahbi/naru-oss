import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { languages } from '@/modules/i18n';

/**
 * naru (2026-11-28): the language choice on the screens before sign-in, so a first
 * visitor can switch before reading anything. The label is written in two languages
 * because the person may not read the one the page opened in. The choice is kept
 * like any other language change (userLanguage preference).
 */
export default function AuthLanguagePicker() {
  const { i18n } = useTranslation();
  const isKo = (i18n?.resolvedLanguage ?? i18n?.language ?? 'en').startsWith('ko');
  const label = isKo ? '언어 · Language' : 'Language';
  return (
    <label className="flex items-center gap-2 rounded-lg border border-border/70 bg-card/80 px-3 py-1.5 text-sm text-foreground shadow-sm backdrop-blur-sm" data-naru="auth-language">
      <Globe className="h-4 w-4 text-muted-foreground" aria-hidden />
      <span className="sr-only">{label}</span>
      <span aria-hidden className="text-xs text-muted-foreground">{label}</span>
      <select
        value={i18n.language}
        onChange={(event) => { void i18n.changeLanguage(event.target.value); }}
        className="cursor-pointer bg-transparent text-sm font-medium text-foreground focus:outline-none"
        aria-label={label}
      >
        {languages.map((lang) => (
          <option key={lang.value} value={lang.value}>{lang.nativeName}</option>
        ))}
      </select>
    </label>
  );
}
