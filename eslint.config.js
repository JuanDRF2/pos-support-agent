import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'

// Standard TypeScript rules. No Nx boundary rules — this is a standalone project.
export default tseslint.config(
  // .lunigma/ is the shared safety base (lunigma-base), not project code.
  { ignores: ['dist/**', 'node_modules/**', '.lunigma/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
)
