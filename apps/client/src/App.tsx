import { useState } from "react";
import { MenuScreen } from "./ui/MenuScreen.js";
import { GameScreen } from "./ui/GameScreen.js";
import { loadSettings, saveSettings } from "./store.js";
import type { RuntimeSettings } from "./game/runtime.js";

type Screen =
  | { kind: "menu" }
  | { kind: "game"; name: string; mode: { type: "create" } | { type: "join"; roomId: string } };

export default function App() {
  const [settings, setSettings] = useState<RuntimeSettings>(() => loadSettings());
  const [screen, setScreen] = useState<Screen>({ kind: "menu" });

  const updateSettings = (next: RuntimeSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  return (
    <>
      {screen.kind === "menu" ? (
        <MenuScreen
          settings={settings}
          onSettingsChange={updateSettings}
          onCreate={(name, mapId) => {
            updateSettings({ ...settings, mapId });
            setScreen({ kind: "game", name, mode: { type: "create" } });
          }}
          onJoin={(name, roomId) => setScreen({ kind: "game", name, mode: { type: "join", roomId } })}
        />
      ) : (
        <GameScreen
          key={screen.mode.type === "join" ? screen.mode.roomId : "create"}
          name={screen.name}
          mode={screen.mode}
          settings={settings}
          onSettingsChange={updateSettings}
          onExit={() => setScreen({ kind: "menu" })}
        />
      )}
    </>
  );
}
