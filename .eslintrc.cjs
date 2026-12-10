module.exports = {
  extends: ["@caravan/eslint-config/app.js", "plugin:react/jsx-runtime"],
  settings: {
    react: { version: "detect" },
    "import/resolver": {
      typescript: { project: "./tsconfig.json" },
    },
  },
};
