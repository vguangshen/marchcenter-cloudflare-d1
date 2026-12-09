import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import tailwindcss from "@tailwindcss/vite";
import { transform } from "lightningcss";
import postcss from "postcss";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Oldest browsers the login page must work in. Many school PCs run 360, QQ or
// Sogou browsers on Chromium 86-110, or iPads that stopped at Safari 14; the
// default target (Chrome 111+) left them a blank or unstyled page.
const BROWSER_TARGET = ["chrome87", "edge88", "firefox78", "safari14"];
const LEGACY_CSS_TARGETS = { chrome: 87 << 16, edge: 88 << 16, firefox: 78 << 16, safari: 14 << 16 };

const BROWSER_CHECK_SOURCE = new URL("./src/browser-check.js", import.meta.url);
const browserCheck = legacyStylesheets => readFileSync(BROWSER_CHECK_SOURCE, "utf8")
    .replace("var LEGACY_STYLESHEETS = __LEGACY_STYLESHEETS__;", `var LEGACY_STYLESHEETS = ${JSON.stringify(legacyStylesheets)};`);

/**
 * Tailwind puts every rule inside @layer, which browsers older than Chrome 99 /
 * Safari 15.4 drop whole. For each stylesheet this writes a copy with the layers
 * unwrapped (in their original order) and colours lowered, named by its own
 * content hash, and writes /browser-check.js (from src/browser-check.js) with
 * the map from each stylesheet to its copy. That script loads the copies only
 * in those browsers, so modern browsers are unaffected.
 */
function legacyLayerlessCss() {
    return {
        name: "mcgo-legacy-layerless-css",
        configureServer(server) {
            server.middlewares.use("/browser-check.js", (_req, res) => {
                res.setHeader("Content-Type", "text/javascript; charset=utf-8");
                res.end(browserCheck({}));
            });
        },
        generateBundle(_options, bundle) {
            const legacyStylesheets = {};
            for (const asset of Object.values(bundle)) {
                if (asset.type !== "asset" || !asset.fileName.endsWith(".css")) continue;
                const source = typeof asset.source === "string" ? asset.source : Buffer.from(asset.source).toString("utf8");
                if (!source.includes("@layer")) continue;
                const root = postcss.parse(source);
                root.walkAtRules("layer", rule => {
                    if (rule.nodes) rule.replaceWith(rule.nodes);
                    else rule.remove(); // an order statement such as `@layer a, b;`
                });
                const { code } = transform({
                    filename: asset.fileName,
                    code: Buffer.from(root.toString()),
                    minify: true,
                    targets: LEGACY_CSS_TARGETS
                });
                const hash = createHash("sha256").update(code).digest("hex").slice(0, 10);
                const fileName = asset.fileName.replace(/.css$/, `.legacy-${hash}.css`);
                this.emitFile({ type: "asset", fileName, source: code });
                legacyStylesheets[`/${asset.fileName}`] = `/${fileName}`;
            }
            this.emitFile({ type: "asset", fileName: "browser-check.js", source: browserCheck(legacyStylesheets) });
        }
    };
}

export default defineConfig({
    plugins: [tailwindcss(), react(), legacyLayerlessCss()],
    build: {
        target: BROWSER_TARGET,
        cssTarget: BROWSER_TARGET
    },
    server: {
        proxy: { '/api': { target: 'http://127.0.0.1:8787' } }
    },
});
