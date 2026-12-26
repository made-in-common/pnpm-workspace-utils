import { createEslintRule } from '../../utils/create'
import { iterateDependencies } from '../../utils/iterate'
import { getPnpmWorkspace, isWorkspacePackageJson } from '../../utils/workspace'

export const RULE_NAME = 'json-valid-catalog'
export type MessageIds = 'invalidCatalog'
export type Options = [
  {
    autofix?: boolean
    autoInsert?: boolean
    autoInsertDefaultSpecifier?: string
    fields?: string[]
  },
]

export const DEFAULT_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'resolutions',
  'overrides',
  'pnpm.overrides',
]

export default createEslintRule<Options, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'layout',
    docs: {
      description: 'Enforce using valid catalog in `package.json`',
    },
    fixable: 'code',
    schema: [
      {
        type: 'object',
        properties: {
          autoInsert: {
            type: 'boolean',
            description: 'Whether to auto insert to catalog if missing',
            default: true,
          },
          autoInsertDefaultSpecifier: {
            type: 'string',
            description: 'Default specifier to use when auto inserting to catalog',
            default: '^0.0.0',
          },
          autofix: {
            type: 'boolean',
            description: 'Whether to autofix the linting error',
            default: true,
          },
          enforceNoConflict: {
            type: 'boolean',
            description: 'Whether to enforce no conflicts when adding packages to catalogs (will create version-specific catalogs)',
            default: true,
          },
          fields: {
            type: 'array',
            description: 'Fields to check for catalog',
            items: { type: 'string' },
            default: DEFAULT_FIELDS,
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      invalidCatalog: 'Catalog "{{specifier}}" for package "{{packageName}}" is not defined in `{{file}}`.',
    },
  },
  defaultOptions: [{}],
  create(context, [options = {}]) {
    const {
      autoInsert = true,
      autofix = true,
      autoInsertDefaultSpecifier = '^0.0.0',
      fields = DEFAULT_FIELDS,
    } = options || {}

    const catalogDependencies = Array.from(iterateDependencies(context, fields))
      .filter(({ specifier }) => specifier.startsWith('catalog:'))

    // Projects that don't use catalogs don't need a `pnpm-workspace.yaml`
    if (!catalogDependencies.length)
      return {}

    const workspace = getPnpmWorkspace(context)
    if (!workspace || !isWorkspacePackageJson(context.filename, workspace))
      return {}

    for (const { packageName, specifier, property } of catalogDependencies) {
      const currentCatalog = specifier.replace(/^catalog:/, '').trim() || 'default'
      const existingCatalogs = workspace.getPackageCatalogs(packageName)
      if (!existingCatalogs.includes(currentCatalog)) {
        const owner = workspace.getCatalogOwner?.(currentCatalog)
        const file = owner?.displayName || 'pnpm-workspace.yaml'
        const canAutoInsert = autoInsert && !owner?.readonly

        context.report({
          node: property.value as any,
          messageId: 'invalidCatalog',
          data: {
            specifier,
            packageName,
            file,
          },
          fix: (!autofix || (!canAutoInsert && !existingCatalogs.length))
            ? undefined
            : (fixer) => {
                let catalog = existingCatalogs[0]
                if (!catalog && canAutoInsert) {
                  catalog = currentCatalog
                  // In a case this might conflicts with the `enforce-catalog` rule,
                  // we set pre to have lower priority
                  workspace.queueChange(() => {
                    workspace.setPackage(catalog, packageName, autoInsertDefaultSpecifier)
                  }, 'pre')
                }
                const nextText = catalog === 'default'
                  ? JSON.stringify('catalog:')
                  : JSON.stringify(`catalog:${catalog}`)
                if (nextText === context.sourceCode.getText(property.value as any))
                  return null
                return fixer.replaceText(
                  property.value as any,
                  nextText,
                )
              },
        })
      }
    }

    return {}
  },
})
