import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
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
