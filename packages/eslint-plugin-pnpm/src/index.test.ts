import type { ESLint, Linter } from 'eslint'
import type { PnpmWorkspaceYamlExtended } from './utils/_read'
import { Linter as ESLintLinter } from 'eslint'
import { defineConfig } from 'eslint/config'
import * as jsoncParser from 'jsonc-eslint-parser'
import { parsePnpmWorkspaceYaml } from 'pnpm-workspace-yaml'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import * as yamlParser from 'yaml-eslint-parser'
import pluginPnpm, { configs, plugin } from './index'

const workspacePath = 'pnpm-workspace.yaml'
let workspace = parsePnpmWorkspaceYaml('')

vi.mock('./utils/_read', () => ({
  findPnpmWorkspace: () => workspacePath,
  readPnpmWorkspace: (): PnpmWorkspaceYamlExtended => ({
    lastRead: 0,
    filepath: workspacePath,
    ...workspace,
    hasQueue: () => false,
    queueChange: () => {},
  }),
}))

describe('flat config extends support', () => {
  it('preserves narrow configs types while remaining assignable to ESLint.Plugin', () => {
    const asPlugin: ESLint.Plugin = pluginPnpm
    expect(asPlugin).toBe(plugin)
    expect(pluginPnpm.configs).toBe(configs)
    expect(pluginPnpm.configs.json[0].plugins?.pnpm).toBe(pluginPnpm)
    expect(pluginPnpm.configs.yaml[0].plugins?.pnpm).toBe(pluginPnpm)

    expectTypeOf(pluginPnpm).toExtend<ESLint.Plugin>()
    expectTypeOf(pluginPnpm.configs.recommended).toEqualTypeOf<Linter.Config[]>()
    expectTypeOf(pluginPnpm.configs.json).toEqualTypeOf<Linter.Config[]>()
    expectTypeOf(pluginPnpm.configs.yaml).toEqualTypeOf<Linter.Config[]>()
  })

  it('works with defineConfig and extends for json and yaml configs', () => {
    const yamlCode = [
      'packages:',
      '  - packages/*',
      'catalogs:',
      '  a:',
      '    react: ^18.2.0',
      '  b:',
      '    react: ^18.2.0',
      '',
    ].join('\n')
    workspace = parsePnpmWorkspaceYaml(yamlCode)

    const flatConfig = defineConfig(
      {
        files: ['package.json', '**/package.json'],
        languageOptions: {
          parser: jsoncParser,
        },
        extends: pluginPnpm.configs.json,
      },
      {
        files: ['pnpm-workspace.yaml'],
        languageOptions: {
          parser: yamlParser,
        },
        extends: pluginPnpm.configs.yaml,
      },
    )

    const linter = new ESLintLinter()

    const jsonMessages = linter.verify(
      JSON.stringify({ dependencies: { react: '^18.2.0' } }, null, 2),
      flatConfig,
      { filename: 'package.json' },
    )
    expect(jsonMessages.map(m => m.ruleId)).toEqual(['pnpm/json-enforce-catalog'])

    const yamlMessages = linter.verify(
      yamlCode,
      flatConfig,
      { filename: 'pnpm-workspace.yaml' },
    )
    expect(yamlMessages.map(m => m.ruleId)).toContain('pnpm/yaml-no-duplicate-catalog-item')
  })

  it('supports recommended, nested array extends, and string plugin extends', () => {
    workspace = parsePnpmWorkspaceYaml('')

    const recommendedConfig = defineConfig({
      files: ['package.json', '**/package.json'],
      extends: pluginPnpm.configs.recommended,
    })

    const nestedArrayConfig = defineConfig({
      files: ['package.json', '**/package.json'],
      extends: [pluginPnpm.configs.json],
    })

    const stringExtendsConfig = defineConfig({
      files: ['package.json', '**/package.json'],
      plugins: {
        pnpm: pluginPnpm,
      },
      extends: ['pnpm/json'],
    })

    const code = JSON.stringify({ dependencies: { react: 'catalog:missing' } }, null, 2)
    const linter = new ESLintLinter()

    for (const config of [recommendedConfig, nestedArrayConfig, stringExtendsConfig]) {
      const messages = linter.verify(code, config, { filename: 'package.json' })
      expect(messages.map(m => m.ruleId)).toEqual(['pnpm/json-valid-catalog'])
    }
  })
})
