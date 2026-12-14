import "./lib/migrate"; // must run before anything reads localStorage
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";
import { selectLibrary, useStore } from "./store/store";
import { initStreaming } from "./store/stream";

initStreaming();

// Development only: lets you poke at the store from the console (window.__telepc).
if (import.meta.env.DEV) (window as unknown as { __telepc: unknown }).__telepc = { useStore, selectLibrary };

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
