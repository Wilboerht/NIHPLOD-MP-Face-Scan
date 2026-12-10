const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  {
    ignores: ["node_modules/**", "dist/**", "project.private.config.json"],
  },
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: "script",
      globals: {
        ...globals.es2021,
        ...globals.node,
        wx: "readonly",
        App: "readonly",
        Page: "readonly",
        Component: "readonly",
        Behavior: "readonly",
        getApp: "readonly",
        getCurrentPages: "readonly",
      },
    },
    rules: {
      // 小程序环境大量使用空 catch 做降级，允许
      "no-empty": ["error", { allowEmptyCatch: true }],
      // 未使用变量：允许 _ 前缀（回调占位）
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrors: "none",
          varsIgnorePattern: "^_",
        },
      ],
      // 业务代码中有意使用常量条件控制流程
      "no-constant-condition": ["error", { checkLoops: false }],
    },
  },
];
