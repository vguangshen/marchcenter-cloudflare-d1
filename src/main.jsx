import "./polyfills.js";
import React from "react";
import ReactDOM from "react-dom/client";
import Root from "./Root.jsx";
import { mark } from "./utils/startupPerf.js";
import AppErrorBoundary from "./components/AppErrorBoundary.jsx";
import { CHUNK_RELOAD_PARAM, isStaleChunkError, recoverFromStaleChunk } from "./utils/staleChunk.js";
import "./index.css";
import "./styles/settings-dark.css";
import "./styles/glass-dock.css";
import "./styles/gift-notice.css";
import "./styles/support-chat.css";
import "./styles/window-motion.css";
import "./components/competition-events/competitionEvents.css";

if (typeof window !== "undefined") {
    // Tells public/browser-check.js the app started in this browser.
    window.__mcgoStarted = true;
    const cleanRecoveryQuery = new URL(window.location.href);
    if (cleanRecoveryQuery.searchParams.has(CHUNK_RELOAD_PARAM)) {
        cleanRecoveryQuery.searchParams.delete(CHUNK_RELOAD_PARAM);
        window.history.replaceState(null, "", `${cleanRecoveryQuery.pathname}${cleanRecoveryQuery.search}${cleanRecoveryQuery.hash}`);
    }

    window.addEventListener("error", (event) => {
        const target = event.target;
        if (target?.tagName === "SCRIPT" && /\/assets\/[A-Za-z0-9_.-]+\.js$/.test(target.src || "")) {
            recoverFromStaleChunk();
        }
    }, true);
    // Vite's preload helper reports a missing chunk or stylesheet here.
    window.addEventListener("vite:preloadError", (event) => {
        // Only swallow the error when a reload is on its way.
        if (recoverFromStaleChunk()) event.preventDefault();
    });
    window.addEventListener("unhandledrejection", (event) => {
        if (isStaleChunkError(event.reason)) {
            event.preventDefault();
            recoverFromStaleChunk();
        }
    });
}

mark('mainJsExecuted');
mark('reactStart');
ReactDOM.createRoot(document.getElementById("root")).render(
    <React.StrictMode>
        <AppErrorBoundary>
            <Root />
        </AppErrorBoundary>
    </React.StrictMode>
);
mark('reactRootMounted');
