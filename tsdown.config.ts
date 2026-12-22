import { defineConfig } from 'tsdown'

export default defineConfig({
  workspace: {
    include: ['packages/*'],
  },
  entry: ['src/index.ts'],
  tsconfig: './tsconfig.build.json',
  dts: true,
  exports: {
    devExports: 'dev',
  },
  deps: {
    onlyBundle: ['@antfu/utils'],
  },
})
