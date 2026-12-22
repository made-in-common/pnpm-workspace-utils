import type { InvalidTestCase, ValidTestCase } from 'eslint-vitest-rule-tester'
import yaml from 'yaml'
import { runYaml } from '../../utils/_test'
import rule, { RULE_NAME } from './yaml-no-anonymous-catalog'

const valids: ValidTestCase[] = [
  // Named catalogs only
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalogs: {
        prod: { vue: '^3.0.0' },
        dev: { vitest: '^3.0.0' },
      },
    }),
  },
  // `catalogs.default` is already the named syntax
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalogs: {
        default: { vue: '^3.0.0' },
      },
    }),
  },
  // No catalogs at all
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      packages: ['packages/*'],
    }),
  },
  // Settings-only grouped catalog without entries
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {
        mode: 'strict',
        unused: 'prune',
      },
      catalogs: {
        prod: { vue: '^3.0.0' },
      },
    }),
  },
  // Settings-only grouped catalog with empty entries map
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {
        mode: 'prefer',
        defaultSaveTarget: 'prod',
        entries: {},
      },
      catalogs: {
        prod: { vue: '^3.0.0' },
      },
    }),
  },
  // Settings-only grouped catalog with null entries
  {
    filename: 'pnpm-workspace.yaml',
    code: `catalog:\n  unused: prune\n  entries:\n`,
  },
]

const invalids: InvalidTestCase[] = [
  // Default catalog alone
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: { vue: '^3.0.0' },
    }),
    errors: [
      { messageId: 'unexpectedAnonymousCatalog' },
    ],
  },
  // Alongside named catalogs - one report, not one per entry
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {
        vue: '^3.0.0',
        vitest: '^3.0.0',
      },
      catalogs: {
        prod: { react: '^19.0.0' },
      },
    }),
    errors: [
      { messageId: 'unexpectedAnonymousCatalog' },
    ],
  },
  // Empty default catalog is still the wrong syntax
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {},
    }),
    errors: [
      { messageId: 'unexpectedAnonymousCatalog' },
    ],
  },
  // Grouped catalog with settings and non-empty entries (reported on `entries`)
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {
        mode: 'strict',
        unused: 'prune',
        entries: {
          vue: '^3.0.0',
        },
      },
    }),
    errors: [
      {
        messageId: 'unexpectedAnonymousCatalog',
        line: 4,
      },
    ],
  },
  // Grouped catalog without settings and with entries
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {
        entries: {
          vue: '^3.0.0',
        },
      },
    }),
    errors: [
      {
        messageId: 'unexpectedAnonymousCatalog',
        line: 1,
      },
    ],
  },
  // Grouped catalog with only empty entries and no settings
  {
    filename: 'pnpm-workspace.yaml',
    code: yaml.stringify({
      catalog: {
        entries: {},
      },
    }),
    errors: [
      {
        messageId: 'unexpectedAnonymousCatalog',
        line: 1,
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
