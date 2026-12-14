import ts from 'typescript-eslint'
export default [{files:['**/*.{ts,tsx}'],languageOptions:{parser:ts.parser},rules:{'no-debugger':'error','no-dupe-keys':'error','no-unreachable':'error','no-constant-binary-expression':'error','no-unsafe-finally':'error','no-empty':'error'}}]
