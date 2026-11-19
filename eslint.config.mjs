// `npm run lint`. Deliberately small: tsc already catches unused code and type
// errors, so this only adds the React hooks rules (hooks called conditionally,
// effects missing dependencies), which tsc can't see.
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  { ignores: ["dist/**", "release/**", "node_modules/**"] },
  {
    files: ["src/ui/**/*.{ts,tsx}", "src/dev/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  }
);
