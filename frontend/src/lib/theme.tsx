import React, { createContext, useContext, useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useI18n } from "./i18n";

export type ThemeMode = "light" | "dark" | "system";

interface ThemeContextValue {
  mode: ThemeMode;
  resolved: "light" | "dark";
  setMode: (mode: ThemeMode) => void;
  cycleMode: () => void;
}

const STORAGE_KEY = "aghub_theme";
const CYCLE_ORDER: ThemeMode[] = ["system", "light", "dark"];

const ThemeContext = createContext<ThemeContextValue>({
  mode: "system",
  resolved: "dark",
  setMode: () => {},
  cycleMode: () => {},
});

function getSystemTheme(): "light" | "dark" {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyThemeClass(resolved: "light" | "dark") {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(resolved);
  root.style.colorScheme = resolved;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(STORAGE_KEY) as ThemeMode | null;
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
    return "system";
  });

  const [resolved, setResolved] = useState<"light" | "dark">(() =>
    mode === "system" ? getSystemTheme() : mode,
  );

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      const next = mode === "system" ? (media.matches ? "dark" : "light") : mode;
      setResolved(next);
      applyThemeClass(next);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [mode]);

  function setMode(next: ThemeMode) {
    localStorage.setItem(STORAGE_KEY, next);
    setModeState(next);
  }

  function cycleMode() {
    const idx = CYCLE_ORDER.indexOf(mode);
    const next = CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
    setMode(next);
  }

  return (
    <ThemeContext.Provider value={{ mode, resolved, setMode, cycleMode }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

/** Compact single-icon cycling button (system -> light -> dark) for logged-in sidebar footer. */
export function ThemeCycleButton() {
  const { mode, cycleMode } = useTheme();
  const { t } = useI18n();

  const label =
    mode === "light" ? t("theme.light") : mode === "dark" ? t("theme.dark") : t("theme.system");
  const title = t("theme.cycleTitle", { mode: label });

  return (
    <button
      type="button"
      onClick={cycleMode}
      title={title}
      aria-label={title}
      className="text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 border border-transparent hover:border-zinc-800 p-1.5 rounded-lg transition"
    >
      {mode === "light" ? (
        <Sun className="w-4 h-4 text-amber-400" />
      ) : mode === "dark" ? (
        <Moon className="w-4 h-4 text-indigo-400" />
      ) : (
        <Monitor className="w-4 h-4" />
      )}
    </button>
  );
}

export function ThemeSwitcher({ compact = false }: { compact?: boolean }) {
  const { mode, setMode } = useTheme();
  const { t } = useI18n();
  const options: { id: ThemeMode; label: string; icon: React.ReactNode }[] = [
    { id: "light", label: t("theme.light"), icon: <Sun className="w-3.5 h-3.5" /> },
    { id: "dark", label: t("theme.dark"), icon: <Moon className="w-3.5 h-3.5" /> },
    { id: "system", label: t("theme.system"), icon: <Monitor className="w-3.5 h-3.5" /> },
  ];

  return (
    <div
      className="theme-switcher inline-flex items-center bg-zinc-900 border border-zinc-800 rounded-xl p-0.5 text-[11px]"
      role="group"
      aria-label={t("theme.ariaLabel")}
    >
      {options.map((opt) => {
        const active = mode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => setMode(opt.id)}
            title={opt.label}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg transition ${
              active
                ? "bg-indigo-600 text-white font-medium shadow-sm"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {opt.icon}
            {!compact && <span>{opt.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
