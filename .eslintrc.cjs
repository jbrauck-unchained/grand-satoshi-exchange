// Formerly @caravan/eslint-config/app.js (the Caravan monorepo's shared app
// config, which isn't published), inlined so this repo stands alone.
const path = require("node:path");

const project = path.resolve(__dirname, "tsconfig.json");

/** @type {import("eslint").Linter.Config} */
module.exports = {
  root: true,
  parser: "@typescript-eslint/parser",
  parserOptions: { project: [project] },
  env: { browser: true, jasmine: true, node: true, jest: true },
  plugins: ["prettier", "import", "react", "@typescript-eslint"],
  extends: [
    "prettier",
    "plugin:testing-library/react",
    "plugin:jest-dom/recommended",
    "eslint:recommended",
    "plugin:import/recommended",
    "plugin:@typescript-eslint/recommended",
    "plugin:react/recommended",
    "plugin:react/jsx-runtime",
  ],
  globals: {
    vi: "readonly",
    describe: "readonly",
    it: "readonly",
    test: "readonly",
    expect: "readonly",
    beforeEach: "readonly",
    afterEach: "readonly",
    beforeAll: "readonly",
    afterAll: "readonly",
  },
  rules: {
    "import/no-unresolved": "error",
    "prettier/prettier": "error",
    quotes: "off",
    "@typescript-eslint/quotes": "off",
    "@typescript-eslint/comma-dangle": "off",
    "@typescript-eslint/no-explicit-any": "off",
    "react/jsx-props-no-spreading": "off",
    "react/jsx-no-bind": "off",
    "react/forbid-prop-types": "off",
  },
  settings: {
    "import/core-modules": ["test-utils"],
    "import/parsers": { "@typescript-eslint/parser": [".ts", ".tsx"] },
    "import/resolver": {
      node: {
        paths: ["src"],
        extensions: [".js", ".jsx", ".ts", ".tsx"],
        moduleDirectory: ["node_modules", "src/"],
      },
      typescript: { alwaysTryTypes: true, project },
    },
    react: { version: "detect" },
  },
};
