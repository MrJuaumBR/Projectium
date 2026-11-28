export const THEME_STORAGE_KEY = "projectium:theme:v1";
export const SKIN_PREFERENCES_STORAGE_KEY = "projectium:skin-preferences:v1";

export const SKINS = [
  { key: "default", label: "Default / Ecosystem" },
  { key: "cyberpunk", label: "Cyberpunk / Night City" },
  { key: "discord", label: "Discord / Community" },
  { key: "solo-leveling", label: "Solo Leveling / Shadow Monarch" },
  { key: "xbox-360", label: "Xbox 360 / Blades and NXE" },
  { key: "windows-xp", label: "Windows XP / Classic Luna" },
];

export const PALETTES = {
  default: [
    { key: "a", name: "Amethyst", swatch: "#8b5cf6" },
    { key: "b", name: "Rose", swatch: "#ec4899" },
    { key: "c", name: "Graphite", swatch: "#64748b" },
    { key: "d", name: "Lagoon", swatch: "#14b8a6" },
  ],
  cyberpunk: [
    { key: "a", name: "Neon Cyan", swatch: "#00e5ff" },
    { key: "b", name: "Hot Magenta", swatch: "#ff2bd6" },
    { key: "c", name: "Acid Lime", swatch: "#bcff00" },
    { key: "d", name: "Ultraviolet", swatch: "#8b5cf6" },
  ],
  discord: [
    { key: "a", name: "Blurple", swatch: "#5865f2" },
    { key: "b", name: "Rose", swatch: "#ec4899" },
    { key: "c", name: "Graphite", swatch: "#64748b" },
    { key: "d", name: "Aqua", swatch: "#00b4d8" },
  ],
  "solo-leveling": [
    { key: "a", name: "Shadow Monarch", swatch: "#3b82f6" },
    { key: "b", name: "Crimson", swatch: "#ef4444" },
    { key: "c", name: "Ice Blue", swatch: "#22d3ee" },
    { key: "d", name: "Violet", swatch: "#8b5cf6" },
  ],
  "xbox-360": [
    { key: "a", name: "Royale Green", swatch: "#107c10" },
    { key: "b", name: "Dashboard Blue", swatch: "#0078d4" },
    { key: "c", name: "Achievement Gold", swatch: "#ffb900" },
    { key: "d", name: "Pulse Red", swatch: "#e81123" },
  ],
  "windows-xp": [
    { key: "a", name: "Luna Blue", swatch: "#0078d4" },
    { key: "b", name: "Rose", swatch: "#ec4899" },
    { key: "c", name: "Olive Green", swatch: "#6b8e23" },
    { key: "d", name: "Silver", swatch: "#94a3b8" },
  ],
};

const SKIN_KEYS = SKINS.map(({ key }) => key);
const MODE_KEYS = ["dark", "light"];
const PALETTE_KEYS = ["a", "b", "c", "d"];

export function normalizeThemeState(input = {}) {
  return {
    skin: SKIN_KEYS.includes(input?.skin) ? input.skin : "default",
    mode: MODE_KEYS.includes(input?.mode) ? input.mode : "dark",
    palette: PALETTE_KEYS.includes(input?.palette) ? input.palette : "a",
  };
}

export function normalizeSkinPreferences(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};

  return Object.fromEntries(
    SKIN_KEYS.filter((skin) => Object.hasOwn(input, skin)).map((skin) => {
      const state = normalizeThemeState({ ...input[skin], skin });
      return [skin, { mode: state.mode, palette: state.palette }];
    }),
  );
}

export function palettesForSkin(skin) {
  const safeSkin = SKIN_KEYS.includes(skin) ? skin : "default";
  return PALETTES[safeSkin];
}

export function readThemeState() {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return raw === null ? null : normalizeThemeState(JSON.parse(raw));
  } catch {
    return normalizeThemeState();
  }
}

export function readSkinPreferences() {
  try {
    const raw = localStorage.getItem(SKIN_PREFERENCES_STORAGE_KEY);
    return raw === null ? {} : normalizeSkinPreferences(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function persistSkinPreferences(input) {
  const preferences = normalizeSkinPreferences(input);
  try {
    localStorage.setItem(
      SKIN_PREFERENCES_STORAGE_KEY,
      JSON.stringify(preferences),
    );
  } catch {
    // The current page remains themed when browser storage is unavailable.
  }
  return preferences;
}

export function applyThemeState(input, { persist = true } = {}) {
  const theme = normalizeThemeState(input);
  const root = document.body;
  root.classList.remove(
    ...SKIN_KEYS.map((skin) => `skin-${skin}`),
    ...MODE_KEYS.map((mode) => `theme-${mode}`),
    ...PALETTE_KEYS.map((palette) => `palette-${palette}`),
  );
  root.classList.add(
    `skin-${theme.skin}`,
    `theme-${theme.mode}`,
    `palette-${theme.palette}`,
  );

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
    } catch {
      // The current page remains themed even when browser storage is unavailable.
    }
  }

  document.dispatchEvent(new CustomEvent("themechange", { detail: theme }));
  return theme;
}
