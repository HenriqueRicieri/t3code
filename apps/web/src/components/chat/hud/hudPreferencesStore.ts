import * as Schema from "effect/Schema";

import { useLocalStorage, writeLocalStorageValue } from "../../../hooks/useLocalStorage";

export const HUD_PREFERENCES_STORAGE_KEY = "t3code:custom-hud:prefs:v1";

export const HudDisplayMode = Schema.Literals(["used", "remaining"]);
export type HudDisplayMode = typeof HudDisplayMode.Type;

export const HudPosition = Schema.Literals(["top", "composer"]);
export type HudPosition = typeof HudPosition.Type;

export const HudPreferencesSchema = Schema.Struct({
  mode: HudDisplayMode,
  position: HudPosition,
  collapsed: Schema.Boolean,
});
export type HudPreferences = typeof HudPreferencesSchema.Type;

export const DEFAULT_HUD_PREFERENCES: HudPreferences = {
  mode: "used",
  position: "top",
  collapsed: false,
};

function updateHudPreferences(updater: (current: HudPreferences) => HudPreferences) {
  writeLocalStorageValue(
    HUD_PREFERENCES_STORAGE_KEY,
    updater,
    DEFAULT_HUD_PREFERENCES,
    HudPreferencesSchema,
    { keepRejected: true },
  );
}

export function setHudPreferences(partial: Partial<HudPreferences>): void {
  updateHudPreferences((current) => ({ ...current, ...partial }));
}

export function toggleHudMode(): void {
  updateHudPreferences((current) => ({
    ...current,
    mode: current.mode === "used" ? "remaining" : "used",
  }));
}

export function toggleHudPosition(): void {
  updateHudPreferences((current) => ({
    ...current,
    position: current.position === "top" ? "composer" : "top",
  }));
}

export function toggleHudCollapsed(): void {
  updateHudPreferences((current) => ({
    ...current,
    collapsed: !current.collapsed,
  }));
}

export function useHudPreferences(): HudPreferences {
  const [prefs] = useLocalStorage(
    HUD_PREFERENCES_STORAGE_KEY,
    DEFAULT_HUD_PREFERENCES,
    HudPreferencesSchema,
  );
  return prefs;
}
