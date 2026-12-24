import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Languages } from "lucide-react";
import { en } from "../locales/en";
import { type TranslationKey, zh } from "../locales/zh";

export type Lang = "zh" | "en";

const STORAGE_KEY = "aghub_lang";

const DICTIONARIES: Record<Lang, Record<TranslationKey, string>> = { zh, en };

interface I18nContextValue {
  lang: Lang;
  dateLocale: string;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  /** Type-safe inline bilingual helper for feature-specific UI copy. */
  tr: (zhText: string, enText: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: "zh",
  dateLocale: "zh-CN",
  setLang: () => {},
  toggleLang: () => {},
  t: (key) => zh[key],
  tr: (zhText) => zhText,
});

function detectInitialLang(): Lang {
  if (typeof window === "undefined") return "zh";
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "zh" || saved === "en") return saved;
  return navigator.language?.toLowerCase().startsWith("en") ? "en" : "zh";
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    localStorage.setItem(STORAGE_KEY, next);
    setLangState(next);
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next: Lang = prev === "zh" ? "en" : "zh";
      localStorage.setItem(STORAGE_KEY, next);
      return next;
    });
  }, []);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => {
      let text = DICTIONARIES[lang][key] ?? zh[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
        }
      }
      return text;
    },
    [lang],
  );

  const tr = useCallback((zhText: string, enText: string) => (lang === "zh" ? zhText : enText), [lang]);

  return (
    <I18nContext.Provider
      value={{
        lang,
        dateLocale: lang === "zh" ? "zh-CN" : "en-US",
        setLang,
        toggleLang,
        t,
        tr,
      }}
    >
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}

export function LanguageSwitcher({ variant = "pill" }: { variant?: "pill" | "icon" }) {
  const { lang, toggleLang, t } = useI18n();

  if (variant === "icon") {
    return (
      <button
        type="button"
        onClick={toggleLang}
        title={t("lang.toggleTitle")}
        aria-label={t("lang.toggleTitle")}
        className="inline-flex items-center justify-center gap-0.5 text-[11px] font-semibold text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 border border-transparent hover:border-zinc-800 px-1.5 py-1 rounded-lg transition"
      >
        <Languages className="w-3.5 h-3.5" />
        <span>{lang === "zh" ? "EN" : "中"}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={toggleLang}
      title={t("lang.toggleTitle")}
      aria-label={t("lang.toggleTitle")}
      className="theme-switcher inline-flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-xl px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:text-white transition"
    >
      <Languages className="w-3.5 h-3.5 text-indigo-400" />
      <span>{lang === "zh" ? "中文 / EN" : "EN / 中文"}</span>
    </button>
  );
}
