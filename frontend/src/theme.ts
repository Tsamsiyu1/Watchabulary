import { ref, watch } from "vue";

import { api, type Theme, type ThemeColors } from "./api/client";
import { isPhone } from "./layout";

/** Gewählte Darstellung des Nutzers, app-weit geteilt. */
export const theme = ref<Theme>("system");
export const defaultColors: ThemeColors = { background: "#1b2333", accent: "#f59e0b" };
export const themeColors = ref<ThemeColors>(defaultColors);

type Scheme = "light" | "dark";
type Rgb = [number, number, number];

const parse = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const mix = (from: string, to: string, amount: number) => {
  const target = parse(to);
  return `#${parse(from)
    .map((c, i) => Math.round(c + (target[i]! - c) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
};

function luminance(hex: string) {
  const [r, g, b] = parse(hex).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Kontrast nach WCAG, 1 bis 21. Ab 4,5 ist normaler Text gut lesbar. */
function contrast(a: string, b: string) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const READABLE = 4.5;
const steps = Array.from({ length: 21 }, (_, i) => i / 20);

/** Schriftfarben aus style.css mit den Flächen, auf denen sie neben Karte und Hintergrund stehen */
const textColors: Record<string, string[]> = {
  "--learned-text": [],
  "--known": ["--green-soft", "--success-soft"],
  "--blue": ["--blue-soft"],
  "--red": ["--red-soft", "--error-soft"],
  "--amber": [],
};

/**
 * Leitet aus Hintergrund und Akzent alle übrigen Farben ab. Schrift wird so weit
 * aufgehellt oder abgedunkelt, bis sie lesbar ist, egal was jemand auswählt.
 * Die Farben der Lernstufen bleiben unberührt, siehe style.css.
 */
function customVariables({ background, accent }: ThemeColors, scheme: Scheme, base: (name: string) => string) {
  const strongest = scheme === "dark" ? "#ffffff" : "#000000";
  const soft = scheme === "dark" ? "#ececee" : "#1d1d1f";
  const text = contrast(soft, background) >= 7 ? soft : strongest;
  // Karten heben sich heller ab. Bei mittleren Tönen mit heller Schrift dunkler, sonst leidet der Kontrast
  const raised = mix(background, "#ffffff", scheme === "dark" ? 0.06 : 0.7);
  const surface = contrast(text, raised) >= 7 || scheme === "light" ? raised : mix(background, "#000000", 0.15);

  /** Tönt die Karte ein, aber nur so stark, dass Schrift darauf lesbar bleibt */
  const tint = (color: string, amount: number) => {
    const step = steps.find((s) => contrast(text, mix(surface, color, amount * (1 - s))) >= READABLE) ?? 1;
    return mix(surface, color, amount * (1 - step));
  };
  const readable = (color: string, on: string[]) =>
    steps.map((s) => mix(color, text, s)).find((c) => on.every((b) => contrast(c, b) >= READABLE)) ?? text;

  const accentSoft = tint(accent, 0.15);
  const hover = mix(surface, background, 0.5);
  const planes = [background, surface, accentSoft];
  const variables: Record<string, string> = {
    "--bg": background,
    "--surface": surface,
    "--hover": hover,
    "--text": text,
    "--muted": readable(mix(text, surface, 0.35), planes),
    "--line": tint(text, 0.16),
    "--accent": accent,
    "--on-accent": contrast("#ffffff", accent) >= READABLE ? "#ffffff" : contrast("#ffffff", accent) > contrast("#000000", accent) ? "#ffffff" : "#000000",
    "--accent-text": readable(accent, planes),
    "--accent-soft": accentSoft,
    // Rahmen um Balken und Legende, falls der Hintergrund selbst blau, gelb oder orange ist
    "--stage-ring": mix(surface, text, 0.5),
  };
  for (const [name, on] of Object.entries(textColors)) variables[name] = readable(base(name), [background, surface, ...on.map(base)]);
  return variables;
}

const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
// --zoom gehört layout.ts
let applied: string[] = [...root.style].filter((name) => name.startsWith("--") && name !== "--zoom");

function setVariables(variables: Record<string, string>) {
  for (const name of applied) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  applied = Object.keys(variables);
}

/** Die Leiste des Handys über der App bekommt die Farbe, die darunter anschließt: Kopfzeile oder, auf dem Handy, Hintergrund */
function colorStatusBar() {
  const phone = isPhone.value;
  const color = getComputedStyle(root).getPropertyValue(phone ? "--bg" : "--surface").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
}

watch(isPhone, colorStatusBar);

function apply() {
  const { background } = themeColors.value;
  let scheme: Scheme;
  if (theme.value === "system") scheme = prefersDark.matches ? "dark" : "light";
  else if (theme.value === "custom") scheme = contrast("#ffffff", background) >= contrast("#000000", background) ? "dark" : "light";
  else scheme = theme.value;

  root.dataset.theme = scheme;
  setVariables({});
  if (theme.value === "custom") {
    const styles = getComputedStyle(root);
    setVariables(customVariables(themeColors.value, scheme, (name) => styles.getPropertyValue(name).trim()));
  }
  colorStatusBar();
}

/** Zeigt eine Darstellung an, ohne sie zu speichern (z. B. während jemand im Farbwähler zieht). */
export function previewTheme(value: Theme, colors: ThemeColors) {
  theme.value = value;
  themeColors.value = colors;
  apply();
}

let saved: { theme: Theme; colors: ThemeColors } = { theme: "system", colors: defaultColors };

/** Zurück zur gespeicherten Darstellung */
export const resetTheme = () => previewTheme(saved.theme, saved.colors);

/** Übernimmt die gespeicherte Darstellung. index.html setzt sie beim nächsten Laden sofort, ohne auf den Server zu warten. */
export function useTheme(value: Theme, colors: ThemeColors | null) {
  saved = { theme: value, colors: colors ?? defaultColors };
  resetTheme();
  const variables = Object.fromEntries(applied.map((name) => [name, root.style.getPropertyValue(name)]));
  try {
    if (value === "system") localStorage.removeItem("theme");
    else localStorage.setItem("theme", JSON.stringify({ scheme: root.dataset.theme, variables }));
  } catch {
    // Ohne localStorage (z. B. gesperrt) kommt der Style erst mit den Einstellungen
  }
}

export async function saveTheme(value: Theme, colors: ThemeColors) {
  previewTheme(value, colors);
  try {
    const settings = await api.saveSettings(value === "custom" ? { theme: value, themeColors: colors } : { theme: value });
    useTheme(settings.theme, settings.themeColors);
  } catch (error) {
    resetTheme();
    throw error;
  }
}

prefersDark.addEventListener("change", () => theme.value === "system" && apply());
colorStatusBar();
