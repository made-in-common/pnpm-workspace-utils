import { describe, expect, it } from 'vitest'
import {
  getCatalogEntries,
  getOverridesRules,
  isGroupedCatalog,
  isGroupedOverrides,
  parsePnpmWorkspaceYaml,
} from '.'

it('should update the catalog package', () => {
  const input = `
catalog:
  '@unocss/core': ^0.66.0
  react: ^18.2.0

catalogs:
  # Don't use React
  react18:
    next: ^13.0.0
    react-dom: ^18.2.0
    react: ^18.2.0
  # Not even React 19
  react19:
    react: ^19.0.0
`

  const pw = parsePnpmWorkspaceYaml(input)
  pw.setPackage('react18', '@vue/compiler-sfc', '^3.0.0')
  pw.setPackage('react18', 'vue', '^3.0.0')
  pw.setPackage('react18', 'nuxt', '^3.0.0')
  pw.setPackage('react18', 'angular', '~16.0.0')
  pw.setPackage('react18', 'react', '^18.3.0')
  pw.setPackage('react19', 'react', '^19.1.0')

  expect(pw.toString()).toMatchInlineSnapshot(`
    "catalog:
      '@unocss/core': ^0.66.0
      react: ^18.2.0

    catalogs:
      # Don't use React
      react18:
        '@vue/compiler-sfc': ^3.0.0
        angular: ~16.0.0
        next: ^13.0.0
        nuxt: ^3.0.0
        react-dom: ^18.2.0
        react: ^18.3.0
        vue: ^3.0.0
      # Not even React 19
      react19:
        react: ^19.1.0
    "
  `)

  expect(pw.getPackageCatalogs('react'))
    .toEqual(['react18', 'react19', 'default'])
})

it('should create when empty', () => {
  const input = ''
  const pw = parsePnpmWorkspaceYaml(input)
  pw.setPackage('default', 'react', '^18.2.0')
  pw.setPackage('vue', 'vue', '^3.0.0')

  expect(pw.toString()).toMatchInlineSnapshot(`
    "catalog:
      react: ^18.2.0
    catalogs:
      vue:
        vue: ^3.0.0
    "
  `)
})

it('should work with anchor & alias', () => {
  const yaml = `
  catalog:
    react: &foo ^18.2.0
    react-dom: *foo
`.trim()

  const pw = parsePnpmWorkspaceYaml(yaml)
  pw.setPackage('default', 'react-dom', '^18.3.0')

  expect(pw.toString()).toMatchInlineSnapshot(`
    "catalog:
      react: &foo ^18.3.0
      react-dom: *foo
    "
  `)

  pw.setPackage('default', 'react', '^18.2.0')
  expect(pw.toString()).toMatchInlineSnapshot(`
    "catalog:
      react: &foo ^18.2.0
      react-dom: *foo
    "
  `)
})

it('should work with define', () => {
  const yaml = `
defines:
  - &react ^18.2.0

catalog:
  react: *react
  react-dom: *react
`.trim()

  const pw = parsePnpmWorkspaceYaml(yaml)
  pw.setPackage('default', 'react-dom', '^18.3.0')

  expect(pw.toString()).toMatchInlineSnapshot(`
    "defines:
      - &react ^18.3.0

    catalog:
      react: *react
      react-dom: *react
    "
  `)

  pw.setContent('')

  expect(pw.toString()).toMatchInlineSnapshot(`
    "null
    "
  `)

  pw.setContent(`
catalog:
  '@unocss/core': ^66.0.0
`)

  pw.setPackage('default', '@unocss/vite', '^66.0.0')

  expect(pw.toString()).toMatchInlineSnapshot(`
    "catalog:
      '@unocss/core': ^66.0.0
      '@unocss/vite': ^66.0.0
    "
  `)
})

describe('preserve formatting', () => {
  it('preseve quotes', () => {
    const yaml1 = `
catalog:
  '@unocss/core': ^66.0.0
`
    const yaml2 = ` 
catalog:
  "@unocss/core": ^66.0.0
`
    const pw1 = parsePnpmWorkspaceYaml(yaml1)
    const pw2 = parsePnpmWorkspaceYaml(yaml2)
    pw1.setPackage('default', '@unocss/vite', '^66.0.0')
    pw2.setPackage('default', '@unocss/vite', '^66.0.0')

    expect(pw1.toString()).toMatchInlineSnapshot(`
      "catalog:
        '@unocss/core': ^66.0.0
        '@unocss/vite': ^66.0.0
      "
    `)
    expect(pw2.toString()).toMatchInlineSnapshot(`
      "catalog:
        "@unocss/core": ^66.0.0
        "@unocss/vite": ^66.0.0
      "
    `)
  })
})

describe('setPackageNoConflicts', () => {
  it('should update the catalog package (no conflicts)', () => {
    const input = `
  catalog:
    '@unocss/core': ^0.66.0
    react: ^18.2.0
  
  catalogs:
    # Don't use React
    react18:
      next: ^13.0.0
      react-dom: ^18.2.0
      react: ^18.2.0
    # Not even React 19
    react19:
      react: ^19.0.0
  `

    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackageNoConflicts('react18', '@vue/compiler-sfc', '^3.0.0')
    pw.setPackageNoConflicts('react18', 'vue', '^3.0.0')
    pw.setPackageNoConflicts('react18', 'nuxt', '^3.0.0')
    pw.setPackageNoConflicts('svelte', 'svelte', '7.1.1')
    pw.setPackageNoConflicts('react18', 'react', '^18.3.0')
    pw.setPackageNoConflicts('react19', 'react', '^19.1.0')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalog:
        '@unocss/core': ^0.66.0
        react: ^18.2.0

      catalogs:
        # Don't use React
        react18:
          '@vue/compiler-sfc': ^3.0.0
          next: ^13.0.0
          nuxt: ^3.0.0
          react-dom: ^18.2.0
          react: ^18.2.0
          vue: ^3.0.0
        # Not even React 19
        react19:
          react: ^19.0.0
        svelte:
          svelte: 7.1.1
        conflicts_react18_h18_3_0:
          react: ^18.3.0
        conflicts_react19_h19_1_0:
          react: ^19.1.0
      "
    `)

    expect(pw.getPackageCatalogs('react'))
      .toEqual([
        'react18',
        'react19',
        'conflicts_react18_h18_3_0',
        'conflicts_react19_h19_1_0',
        'default',
      ])
  })

  it('should set package in default catalog', () => {
    const workspace = parsePnpmWorkspaceYaml('')
    workspace.setPackageNoConflicts('default', 'foo', '^1.0.0')
    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalog:
        foo: ^1.0.0
      "
    `)
  })

  it('should set package in catalogs:default', () => {
    const input = `
  catalogs:
    default:
      bar: ^1.2.3
  `
    const workspace = parsePnpmWorkspaceYaml(input)
    workspace.setPackageNoConflicts('default', 'foo', '^1.0.0')
    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalogs:
        default:
          bar: ^1.2.3
          foo: ^1.0.0
      "
    `)
  })

  it('should set package in named catalog', () => {
    const workspace = parsePnpmWorkspaceYaml('')
    workspace.setPackageNoConflicts('dev', 'foo', '^1.0.0')
    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalogs:
        dev:
          foo: ^1.0.0
      "
    `)
  })

  it('should get package catalogs', () => {
    const workspace = parsePnpmWorkspaceYaml(`
catalog:
  foo: ^1.0.0
catalogs:
  dev:
    bar: ^2.0.0
  prod:
    foo: ^3.0.0
`)
    expect(workspace.getPackageCatalogs('foo')).toEqual(['prod', 'default'])
    expect(workspace.getPackageCatalogs('bar')).toEqual(['dev'])
    expect(workspace.getPackageCatalogs('baz')).toEqual([])
  })

  it('should handle version conflicts by creating version-specific catalogs', () => {
    const workspace = parsePnpmWorkspaceYaml(`
catalogs:
  dev:
    foo: ^1.0.0
`)
    // Adding the same package with the same version should not create a new entry
    workspace.setPackageNoConflicts('dev', 'foo', '^1.0.0')
    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalogs:
        dev:
          foo: ^1.0.0
      "
    `)

    // Adding the same package with a different version should create a new catalog with version-based name
    workspace.setPackageNoConflicts('dev', 'foo', '^2.0.0')
    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalogs:
        dev:
          foo: ^1.0.0
        conflicts_dev_h2_0_0:
          foo: ^2.0.0
      "
    `)

    // Adding the same package with yet another version should create another new catalog with version-based name
    workspace.setPackageNoConflicts('dev', 'foo', '~3.0.0')
    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalogs:
        dev:
          foo: ^1.0.0
        conflicts_dev_h2_0_0:
          foo: ^2.0.0
        conflicts_dev_t3_0_0:
          foo: ~3.0.0
      "
    `)

    // Test with default catalog as well
    const workspace2 = parsePnpmWorkspaceYaml(`
catalog:
  bar: ^1.0.0
`)
    workspace2.setPackageNoConflicts('default', 'bar', '^2.0.0')
    expect(workspace2.toString()).toMatchInlineSnapshot(`
      "catalog:
        bar: ^1.0.0
      catalogs:
        conflicts_bar_h2_0_0:
          bar: ^2.0.0
      "
    `)

    // Test with exact version vs caret version
    const workspace3 = parsePnpmWorkspaceYaml(`
catalogs:
  test:
    baz: 1.0.0
`)
    workspace3.setPackageNoConflicts('test', 'baz', '^1.0.0')
    expect(workspace3.toString()).toMatchInlineSnapshot(`
      "catalogs:
        test:
          baz: 1.0.0
        conflicts_test_h1_0_0:
          baz: ^1.0.0
      "
    `)

    // Test with complex version ranges
    const workspace4 = parsePnpmWorkspaceYaml(`
catalogs:
  complex:
    qux: ^2.0.0
`)

    // First, verify that the workspace was properly initialized
    expect(workspace4.toString()).toMatchInlineSnapshot(`
      "catalogs:
        complex:
          qux: ^2.0.0
      "
    `)

    // Now set the package with a different version
    workspace4.setPackageNoConflicts('complex', 'qux', '^2.5.0')

    // The expected result should have both the original catalog and a new catalog with a version-based name
    expect(workspace4.toString()).toMatchInlineSnapshot(`
      "catalogs:
        complex:
          qux: ^2.0.0
        conflicts_complex_h2_5_0:
          qux: ^2.5.0
      "
    `)

    // Test with same version format but different values
    const workspace5 = parsePnpmWorkspaceYaml(`
catalogs:
  versions:
    lib: 1.0.0
`)
    workspace5.setPackageNoConflicts('versions', 'lib', '1.0.1')

    expect(workspace5.toString()).toMatchInlineSnapshot(`
      "catalogs:
        versions:
          lib: 1.0.0
        conflicts_versions_1_0_1:
          lib: 1.0.1
      "
    `)
  })

  it('should handle simple version conflicts correctly', () => {
    const workspace = parsePnpmWorkspaceYaml(`
catalogs:
  simple:
    test: 1.0.0
`)
    workspace.setPackageNoConflicts('simple', 'test', '2.0.0')

    expect(workspace.toString()).toMatchInlineSnapshot(`
      "catalogs:
        simple:
          test: 1.0.0
        conflicts_simple_2_0_0:
          test: 2.0.0
      "
    `)
  })
})

describe('grouped catalog and overrides form', () => {
  it('distinguishes grouped vs flat catalog', () => {
    expect(isGroupedCatalog({
      mode: 'strict',
      unused: 'prune',
      entries: { typescript: '6.0.3' },
    })).toBe(true)
    expect(isGroupedCatalog({ entries: {} })).toBe(true)
    expect(isGroupedCatalog({ entries: null })).toBe(true)
    expect(isGroupedCatalog({ mode: 'strict' })).toBe(true)
    expect(isGroupedCatalog({ unused: 'prune' })).toBe(true)
    expect(isGroupedCatalog({ mode: 'prefer', unused: 'ignore', defaultSaveTarget: 'prod' })).toBe(true)

    expect(isGroupedCatalog({})).toBe(false)
    expect(isGroupedCatalog(null)).toBe(false)
    expect(isGroupedCatalog(undefined)).toBe(false)
    expect(isGroupedCatalog({ react: '^18.2.0' })).toBe(false)
    expect(isGroupedCatalog({ entries: '^1.0.0' })).toBe(false)
    expect(isGroupedCatalog({ mode: '^1.0.0' })).toBe(false)
    expect(isGroupedCatalog({ unused: '^2.0.0' })).toBe(false)
  })

  it('distinguishes grouped vs flat overrides', () => {
    expect(isGroupedOverrides({
      unused: 'ignore',
      rules: { foo: 'catalog:prod' },
    })).toBe(true)
    expect(isGroupedOverrides({ rules: {} })).toBe(true)
    expect(isGroupedOverrides({ rules: null })).toBe(true)
    expect(isGroupedOverrides({ unused: 'warn' })).toBe(true)

    expect(isGroupedOverrides({})).toBe(false)
    expect(isGroupedOverrides(null)).toBe(false)
    expect(isGroupedOverrides({ foo: 'catalog:prod' })).toBe(false)
    expect(isGroupedOverrides({ rules: '^1.0.0' })).toBe(false)
    expect(isGroupedOverrides({ unused: '^1.0.0' })).toBe(false)
  })

  it('extracts entries and rules from flat and grouped forms', () => {
    expect(getCatalogEntries({ react: '^18.2.0' })).toEqual({ react: '^18.2.0' })
    expect(getCatalogEntries({
      mode: 'strict',
      entries: { typescript: '6.0.3' },
    })).toEqual({ typescript: '6.0.3' })
    expect(getCatalogEntries({ mode: 'strict' })).toBeUndefined()
    expect(getCatalogEntries({ entries: '^1.0.0' })).toEqual({ entries: '^1.0.0' })

    expect(getOverridesRules({ foo: '^1.0.0' })).toEqual({ foo: '^1.0.0' })
    expect(getOverridesRules({
      unused: 'ignore',
      rules: { foo: 'catalog:' },
    })).toEqual({ foo: 'catalog:' })
    expect(getOverridesRules({ unused: 'ignore' })).toBeUndefined()
    expect(getOverridesRules({ rules: '^1.0.0' })).toEqual({ rules: '^1.0.0' })
  })

  it('reads and updates grouped default catalog entries', () => {
    const input = `
packages:
  - app

catalog:
  mode: strict
  unused: prune
  entries:
    typescript: 6.0.3
`
    const pw = parsePnpmWorkspaceYaml(input)

    expect(pw.getPackageCatalogs('typescript')).toEqual(['default'])
    expect(pw.getPackageCatalogs('mode')).toEqual([])
    expect(pw.getPackageCatalogs('unused')).toEqual([])
    expect(pw.getPackageCatalogs('entries')).toEqual([])

    expect(pw.hasSpecifierConflicts('default', 'typescript', '6.0.3')).toEqual({
      conflicts: false,
      newCatalogName: 'default',
      existingSpecifier: '6.0.3',
    })
    expect(pw.hasSpecifierConflicts('default', 'typescript', '5.9.0')).toEqual({
      conflicts: true,
      newCatalogName: 'conflicts_typescript_5_9_0',
      existingSpecifier: '6.0.3',
    })

    pw.setPackage('default', 'react', '^19.0.0')
    pw.setPackage('default', 'mode', '^2.0.0')
    pw.setPackage('default', 'typescript', '6.0.4')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "packages:
        - app

      catalog:
        mode: strict
        unused: prune
        entries:
          mode: ^2.0.0
          react: ^19.0.0
          typescript: 6.0.4
      "
    `)
    expect(pw.getPackageCatalogs('mode')).toEqual(['default'])
  })

  it('creates catalog.entries when setting package on settings-only grouped catalog', () => {
    const input = `
catalog:
  mode: strict
  unused: prune
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackage('default', 'typescript', '6.0.3')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalog:
        mode: strict
        unused: prune
        entries:
          typescript: 6.0.3
      "
    `)
  })

  it('expands empty flow entries map to block map on insert', () => {
    const input = `
catalog:
  mode: prefer
  defaultSaveTarget: prod
  entries: {}
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackage('default', 'typescript', '6.0.3')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalog:
        mode: prefer
        defaultSaveTarget: prod
        entries:
          typescript: 6.0.3
      "
    `)
  })

  it('handles setPackageNoConflicts with grouped catalog', () => {
    const input = `
catalog:
  mode: strict
  entries:
    react: ^18.2.0
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackageNoConflicts('default', 'vue', '^3.5.0')
    pw.setPackageNoConflicts('default', 'react', '^19.0.0')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalog:
        mode: strict
        entries:
          react: ^18.2.0
          vue: ^3.5.0
      catalogs:
        conflicts_react_h19_0_0:
          react: ^19.0.0
      "
    `)
  })

  it('supports grouped named catalogs', () => {
    const input = `
catalogs:
  legacy:
    unused: prune
    entries:
      react: ^17.0.0
`
    const pw = parsePnpmWorkspaceYaml(input)
    expect(pw.getPackageCatalogs('react')).toEqual(['legacy'])
    expect(pw.getPackageCatalogs('unused')).toEqual([])

    pw.setPackage('legacy', 'react-dom', '^17.0.0')
    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalogs:
        legacy:
          unused: prune
          entries:
            react: ^17.0.0
            react-dom: ^17.0.0
      "
    `)
  })

  it('keeps flat form when packages are literally named entries or mode', () => {
    const input = `
catalog:
  entries: ^1.0.0
  mode: ^2.0.0
`
    const pw = parsePnpmWorkspaceYaml(input)
    expect(pw.getPackageCatalogs('entries')).toEqual(['default'])
    expect(pw.getPackageCatalogs('mode')).toEqual(['default'])

    pw.setPackage('default', 'react', '^19.0.0')
    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalog:
        entries: ^1.0.0
        mode: ^2.0.0
        react: ^19.0.0
      "
    `)
  })
})

describe('preserve comments (#13)', () => {
  it('preserves comments in non-empty catalog', () => {
    const input = `# workspace header
packages:
  - packages/*

# default catalog
catalog:
  # react core
  react: ^18.2.0 # pinned
  # vue core
  vue: ^3.0.0
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackage('default', 'svelte', '^5.0.0')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "# workspace header
      packages:
        - packages/*

      # default catalog
      catalog:
        # react core
        react: ^18.2.0 # pinned
        svelte: ^5.0.0
        # vue core
        vue: ^3.0.0
      "
    `)
  })

  it('preserves comments on empty catalog section', () => {
    const input = `packages:
  - packages/*

# before catalog
catalog:
  # inside empty catalog
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackage('default', 'react', '^18.2.0')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "packages:
        - packages/*

      # before catalog
      catalog:
        # inside empty catalog
        react: ^18.2.0
      "
    `)
  })

  it('preserves comments on empty catalogs and named catalog sections', () => {
    const input = `catalogs:
  # before prod
  prod:
    # inside prod
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackage('prod', 'react', '^18.2.0')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalogs:
        # before prod
        prod:
          # inside prod
          react: ^18.2.0
      "
    `)

    const emptyCatalogs = `catalogs:
  # todo add named catalogs
`
    const pw2 = parsePnpmWorkspaceYaml(emptyCatalogs)
    pw2.setPackage('prod', 'react', '^18.2.0')

    expect(pw2.toString()).toMatchInlineSnapshot(`
      "catalogs:
        # todo add named catalogs
        prod:
          react: ^18.2.0
      "
    `)
  })

  it('preserves comments on empty grouped catalog.entries section', () => {
    const input = `catalog:
  mode: strict
  entries:
    # inside empty entries
`
    const pw = parsePnpmWorkspaceYaml(input)
    pw.setPackage('default', 'typescript', '6.0.3')

    expect(pw.toString()).toMatchInlineSnapshot(`
      "catalog:
        mode: strict
        entries:
          # inside empty entries
          typescript: 6.0.3
      "
    `)
  })
})
