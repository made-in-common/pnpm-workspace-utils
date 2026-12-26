import type { InvalidTestCase, ValidTestCase } from 'eslint-vitest-rule-tester'
import { Linter } from 'eslint'
import * as jsoncParser from 'jsonc-eslint-parser'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getMockedFindPnpmWorkspace, getMockedWorkspace, runJson } from '../../utils/_test'
import rule, { RULE_NAME } from './json-valid-catalog'

const valids: ValidTestCase[] = [
  {
    filename: 'package.json',
    code: JSON.stringify({}),
  },
  {
    description: 'Supports grouped default catalog (catalog.entries)',
    filename: 'package.json',
    code: JSON.stringify({
      devDependencies: {
        typescript: 'catalog:',
      },
    }, null, 2),
    async before() {
      getMockedWorkspace().setContent(`
catalog:
  mode: strict
  unused: prune
  entries:
    typescript: 6.0.3
`)
    },
    async after() {
      getMockedWorkspace().setContent('')
    },
  },
]

const invalids: InvalidTestCase[] = [
  {
    filename: 'package.json',
    code: JSON.stringify({
      dependencies: {
        'react-dom': 'catalog:react-dom',
        'react': '^18.2.0',
      },
      devDependencies: {
        'react-native': 'catalog:react-native',
      },
      pnpm: {
        overrides: {
          foo: '^1.23.0',
          bar: 'catalog:bar',
        },
      },
    }, null, 2),
    errors: [
      { messageId: 'invalidCatalog' },
      { messageId: 'invalidCatalog' },
      { messageId: 'invalidCatalog' },
    ],
    output: async (value) => {
      expect(value)
        .toMatchInlineSnapshot(`
          "{
            "dependencies": {
              "react-dom": "catalog:react-dom",
              "react": "^18.2.0"
            },
            "devDependencies": {
              "react-native": "catalog:react-native"
            },
            "pnpm": {
              "overrides": {
                "foo": "^1.23.0",
                "bar": "catalog:bar"
              }
            }
          }"
        `)

      const workspace = getMockedWorkspace()
      expect(workspace.toString())
        .toMatchInlineSnapshot(`
          "catalogs:
            react-dom:
              react-dom: ^0.0.0
            react-native:
              react-native: ^0.0.0
            bar:
              bar: ^0.0.0
          "
        `)
    },
    async after() {
      getMockedWorkspace().setContent('')
    },
  },
  {
    description: 'Autofixes missing entries into grouped catalog.entries and does not treat catalog settings as packages',
    filename: 'package.json',
    code: JSON.stringify({
      dependencies: {
        mode: 'catalog:',
        vue: 'catalog:',
      },
      devDependencies: {
        typescript: 'catalog:',
      },
    }, null, 2),
    errors: [
      { messageId: 'invalidCatalog' },
      { messageId: 'invalidCatalog' },
    ],
    async before() {
      getMockedWorkspace().setContent(`
catalog:
  mode: strict
  unused: prune
  entries:
    typescript: 6.0.3
`)
    },
    output: async (value) => {
      expect(value).toBe(JSON.stringify({
        dependencies: {
          mode: 'catalog:',
          vue: 'catalog:',
        },
        devDependencies: {
          typescript: 'catalog:',
        },
      }, null, 2))

      expect(getMockedWorkspace().toString())
        .toMatchInlineSnapshot(`
          "catalog:
            mode: strict
            unused: prune
            entries:
              mode: ^0.0.0
              typescript: 6.0.3
              vue: ^0.0.0
          "
        `)
    },
    async after() {
      getMockedWorkspace().setContent('')
    },
  },
  {
    description: 'Autofixes missing entries into settings-only grouped catalog by creating catalog.entries',
    filename: 'package.json',
    code: JSON.stringify({
      dependencies: {
        vue: 'catalog:',
      },
    }, null, 2),
    errors: [
      { messageId: 'invalidCatalog' },
    ],
    async before() {
      getMockedWorkspace().setContent(`
catalog:
  mode: strict
  unused: prune
`)
    },
    output: async () => {
      expect(getMockedWorkspace().toString())
        .toMatchInlineSnapshot(`
          "catalog:
            mode: strict
            unused: prune
            entries:
              vue: ^0.0.0
          "
        `)
    },
    async after() {
      getMockedWorkspace().setContent('')
    },
  },
]

runJson({
  name: RULE_NAME,
  rule,
  valid: valids,
  invalid: invalids,
})

describe(`${RULE_NAME} without pnpm-workspace.yaml`, () => {
  beforeEach(() => {
    getMockedFindPnpmWorkspace().mockReturnValue(undefined)
  })

  afterEach(() => {
    getMockedFindPnpmWorkspace().mockReset()
  })

  function lint(packageJson: object) {
    return new Linter().verify(JSON.stringify(packageJson, null, 2), {
      files: ['package.json'],
      languageOptions: { parser: jsoncParser },
      plugins: {
        pnpm: {
          rules: { [RULE_NAME]: rule },
        },
      },
      rules: { [`pnpm/${RULE_NAME}`]: 'error' },
    }, { filename: 'package.json' })
  }

  it('ignores package.json that does not use catalogs', () => {
    expect(lint({
      name: 'demo',
      dependencies: { react: '^18.2.0' },
    })).toEqual([])
  })

  it('throws when a catalog is used', () => {
    expect(() => lint({
      dependencies: { react: 'catalog:' },
    }))
      .toThrow('pnpm-workspace.yaml not found')
  })
})
