import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/app.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element not found");
}

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

const boot = document.getElementById("afg-boot");
if (boot) {
  boot.classList.add("afg-boot--hide");
  window.setTimeout(() => boot.remove(), 250);
}
