// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/artifacts/**",
      "**/cache/**",
      "**/typechain-types/**",
      "**/coverage/**",
      "**/.source/**",
      "apps/web/**",
    ],
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-require-imports": "warn",
      "@typescript-eslint/ban-ts-comment": "warn",
      "no-console": "off",
    },
  },
  {
    files: ["packages/cli/test/**/*.js"],
    languageOptions: {
      globals: {
        __dirname: "readonly",
        afterEach: "readonly",
        beforeEach: "readonly",
        Buffer: "readonly",
        describe: "readonly",
        it: "readonly",
        process: "readonly",
        require: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
);
