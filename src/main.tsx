import React from "react";
import ReactDOM from "react-dom/client";
import App from "@/App";
import { loadPersistedSettings } from "@/lib/persistedSettings";
import "@/index.css";

async function bootstrap() {
  // settings.json is the single source of truth. Hydrate every persisted
  // preference (and migrate old localStorage values once) before the first
  // render so layout, theme, volume and sorting never flash defaults.
  await loadPersistedSettings();

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
