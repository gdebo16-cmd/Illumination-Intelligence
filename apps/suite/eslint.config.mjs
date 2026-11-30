import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// The suite's one layout rule (core/creators/plugin.ts): an app in features/ imports from core/ and
// from itself, never from another app, and core/ imports from no app. What one app needs from
// another goes through its plugin. app/ (the routes) and features/plugins.ts (the list of plugins)
// are the two places that may import any app.
const APPS = ["aegis", "aether", "aria", "astra", "eclipse", "eos", "halo", "prism", "umbra"];
const crossing = (message, apps) => ({
  "no-restricted-imports": ["error", { patterns: [{
    // "@/features/prism/…" and the same folder reached with "../" steps.
    regex: `^(@/features/|(\.\./)+(features/)?)(${apps.join("|")})(/|$)`,
    message,
  }] }],
});
const layoutRules = [
  ...APPS.map((app) => ({
    files: [`features/${app}/**/*.{ts,tsx}`],
    rules: crossing(
      `${app} may not import another app. Ask core for it: the other app offers it through its plugin (core/creators/plugin.ts).`,
      APPS.filter((other) => other !== app),
    ),
  })),
  {
    files: ["core/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{
        regex: "^(@/features/|(\.\./)+features/)",
        message: "core/ may not import an app. Let the app plug it in (core/creators/plugin.ts).",
      }] }],
    },
  },
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  ...layoutRules,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // The two build folders `suite rebuild` switches between (tools/suite).
    ".next-a/**",
    ".next-b/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // React 18's minified browser builds for artifacts, copied unchanged (vendor/artifact-runtime/README.md).
    "vendor/artifact-runtime/**",
  ]),
]);

export default eslintConfig;
