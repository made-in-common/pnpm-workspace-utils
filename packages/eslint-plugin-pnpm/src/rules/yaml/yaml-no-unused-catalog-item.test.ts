import type { InvalidTestCase, ValidTestCase } from 'eslint-vitest-rule-tester'
import yaml from 'yaml'
import { runYaml } from '../../utils/_test'
import rule, { RULE_NAME } from './yaml-no-unused-catalog-item'

const valids: ValidTestCase[] = [
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: [
        'packages/*',
      ],
      catalogs: {
        prod: {
          empathic: '*',
        },
        dev: {
          '@typescript-eslint/parser': '*',
        },
      },
    }),
  },
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: null,
      overrides: {
        foo: 'catalog:prod',
      },
      catalogs: {
        prod: {
          foo: '*',
        },
      },
    }),
  },
  // Grouped catalog.entries referenced by grouped overrides.rules
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: null,
      overrides: {
        unused: 'ignore',
        rules: {
          foo: 'catalog:',
          bar: 'catalog:prod',
        },
      },
      catalog: {
        mode: 'strict',
        unused: 'prune',
        entries: {
          foo: '*',
        },
      },
      catalogs: {
        prod: {
          unused: 'prune',
          entries: {
            bar: '*',
          },
        },
      },
    }),
  },
  // Settings-only grouped catalog and overrides
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: null,
      overrides: {
        unused: 'ignore',
      },
      catalog: {
        mode: 'strict',
        unused: 'prune',
      },
    }),
  },
]

const invalids: InvalidTestCase[] = [
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: [
        'packages/*',
      ],
      catalog: {
        foo: 'bar',
      },
      catalogs: {
        react: {
          react: '^18.2.0',
        },
      },
    }),
    errors: [
      {
        messageId: 'unusedCatalogItem',
        data: { catalogItem: 'foo:default' },
      },
      {
        messageId: 'unusedCatalogItem',
        data: { catalogItem: 'react:react' },
      },
    ],
  },
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: [
        'packages/*',
      ],
      catalogs: {
        test: {
          'never-used-package': '*',
        },
      },
    }),
    errors: [
      {
        messageId: 'unusedCatalogItem',
        data: { catalogItem: 'never-used-package:test' },
      },
    ],
  },
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: null,
      overrides: {
        foo: 'catalog:prod',
        bar: '*',
      },
      catalogs: {
        prod: {
          foo: '*',
          bar: '*',
        },
      },
    }),
    errors: 1,
  },
  // Grouped catalog.entries and grouped overrides.rules: only unused package entry is reported
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: null,
      overrides: {
        unused: 'ignore',
        rules: {
          usedPkg: 'catalog:',
        },
      },
      catalog: {
        mode: 'strict',
        unused: 'prune',
        entries: {
          usedPkg: '*',
          unusedPkg: '^1.0.0',
        },
      },
      catalogs: {
        legacy: {
          unused: 'prune',
          entries: {
            unusedLegacy: '^2.0.0',
          },
        },
      },
    }),
    errors: [
      {
        messageId: 'unusedCatalogItem',
        data: { catalogItem: 'unusedPkg:default' },
      },
      {
        messageId: 'unusedCatalogItem',
        data: { catalogItem: 'unusedLegacy:legacy' },
      },
    ],
  },
]

runYaml({
  name: RULE_NAME,
  rule,
  valid: valids,
  invalid: invalids,
})
