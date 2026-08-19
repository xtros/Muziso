import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./App.css";

// Disable the default browser context menu globally
document.addEventListener("contextmenu", (e) => e.preventDefault());

// Disable F7 Caret Browsing prompt and unwanted browser shortcuts globally
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "F7" || e.code === "F7" || e.keyCode === 118) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }
}, true);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
