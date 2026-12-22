import type { YAMLMap, Scalar as YAMLScalar } from 'yaml'
import { isDeepEqual, toArray } from '@antfu/utils'
import yaml, { isMap, isScalar } from 'yaml'
import { createEslintRule } from '../../utils/create'
import { getWorkspaceYamlTarget } from '../../utils/workspace'

export const RULE_NAME = 'yaml-enforce-settings'
export type MessageIds = 'requiredFieldsMissing' | 'settingMismatch' | 'settingMissing' | 'forbiddenFieldFound'
export type Options = [
  {
    autofix?: boolean
    settings?: Record<string, any>
    requiredFields?: Record<string, any> | (string | Record<string, any>)[]
    forbiddenFields?: string[]
  },
]

export default createEslintRule<Options, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: {
      description: 'Enforce settings in `pnpm-workspace.yaml`',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          autofix: {
            type: 'boolean',
            description: 'Whether to autofix the linting error',
            default: true,
          },
          settings: {
            description: 'Exact settings to enforce, for both keys and values. Auto-fixable.',
            type: 'object',
          },
          requiredFields: {
            description: 'Required settings fields to enforce, regardless of their values. Pass an object (or objects in the array) with default values to make missing fields autofixable.',
            oneOf: [
              {
                type: 'object',
              },
              {
                type: 'array',
                items: {
                  oneOf: [
                    { type: 'string' },
                    { type: 'object' },
                  ],
                },
              },
            ],
          },
          forbiddenFields: {
            description: 'Forbidden settings fields to enforce, regardless of their values. Not-autofixable.',
            type: 'array',
            items: {
              type: 'string',
            },
          },
        },
      },
    ],
    messages: {
      requiredFieldsMissing: 'Required settings fields {{keys}} are missing in `pnpm-workspace.yaml`.',
      settingMissing: 'Setting "{{key}}" is missing in `pnpm-workspace.yaml`.',
      settingMismatch: 'Setting "{{key}}" has mismatch value. Expected: {{expected}}, Actual: {{actual}}.',
      forbiddenFieldFound: 'Forbidden setting field "{{key}}" is found in `pnpm-workspace.yaml`.',
    },
  },
  defaultOptions: [
    {
      autofix: true,
      settings: {},
      requiredFields: [],
      forbiddenFields: [],
    },
  ],
  create(context, [options = {}]) {
    const {
      autofix = true,
      settings = {},
      requiredFields = [],
      forbiddenFields = [],
    } = options || {}

    const requiredFieldsMap = new Map<string, any>()
    for (const entry of toArray(requiredFields)) {
      if (typeof entry === 'string') {
        if (!requiredFieldsMap.has(entry))
          requiredFieldsMap.set(entry, undefined)
      }
      else if (entry && typeof entry === 'object') {
        for (const [key, value] of Object.entries(entry)) {
          if (value !== undefined || !requiredFieldsMap.has(key))
            requiredFieldsMap.set(key, value)
        }
      }
    }

    if (Object.keys(settings).length === 0 && requiredFieldsMap.size === 0 && forbiddenFields.length === 0)
      throw new Error('Either `settings` or `requiredFields` or `forbiddenFields` must be provided, this rule is not functional currently.')

    const target = getWorkspaceYamlTarget(context)
    if (!target)
      return {}

    const { workspace, file } = target
    if (workspace.hasChanged() || workspace.hasQueue())
      return {}

    file.setContent(context.sourceCode.text)
    const parsed: any = file.toJSON() || {}
    const doc = file.getDocument()

    function resolveFieldTarget(key: string): {
      check: boolean
      local: boolean
      data: Record<string, any>
    } {
      const owner = workspace.getSettingOwner?.([key]) ?? file
      if (owner.filepath === file.filepath)
        return { check: true, local: true, data: parsed }
      if (owner.readonly && file.isRoot)
        return { check: true, local: false, data: (owner.toJSON() || {}) as Record<string, any> }
      return { check: false, local: false, data: {} }
    }

    const missingFields: string[] = []
    const missingFixableFields = new Map<string, any>()
    for (const [key, defaultValue] of requiredFieldsMap) {
      const fieldTarget = resolveFieldTarget(key)
      if (!fieldTarget.check)
        continue
      if (!Object.hasOwn(fieldTarget.data, key)) {
        if (defaultValue !== undefined && fieldTarget.local)
          missingFixableFields.set(key, defaultValue)
        else
          missingFields.push(key)
      }
    }
    if (missingFields.length > 0) {
      context.report({
        loc: {
          start: context.sourceCode.getLocFromIndex(0),
          end: context.sourceCode.getLocFromIndex(0),
        },
        messageId: 'requiredFieldsMissing',
        data: {
          keys: missingFields.map(i => JSON.stringify(i)).join(', '),
        },
      })
    }
    if (missingFixableFields.size > 0) {
      const contents = doc.contents
      const isBlockMap = isMap(contents) && !contents.flow && !!contents.range
      const isFlowMap = isMap(contents) && !!contents.flow
      const isEmptyDoc = contents == null || (isScalar(contents) && contents.value == null)

      context.report({
        loc: {
          start: context.sourceCode.getLocFromIndex(0),
          end: context.sourceCode.getLocFromIndex(0),
        },
        messageId: 'requiredFieldsMissing',
        data: {
          keys: Array.from(missingFixableFields.keys(), i => JSON.stringify(i)).join(', '),
        },
        fix: autofix && (isBlockMap || isFlowMap || isEmptyDoc)
          ? (fixer) => {
              const text = context.sourceCode.text
              if (isBlockMap) {
                const insertPos = contents.range![0]
                const lineStart = text.lastIndexOf('\n', insertPos - 1) + 1
                const indent = text.slice(lineStart, insertPos)
                const serialized = yaml.stringify(missingFixableFields, { collectionStyle: 'block' })
                const formatted = indent
                  ? serialized.replace(/^(?!$)/gm, indent)
                  : serialized
                return fixer.insertTextBeforeRange([lineStart, lineStart], `${formatted}\n`)
              }
              const nextDoc: yaml.Document = yaml.parseDocument(text)
              if (isMap(nextDoc.contents)) {
                for (const [key, value] of missingFixableFields)
                  nextDoc.contents.items.push(nextDoc.createPair(key, value))
                return fixer.replaceTextRange([0, text.length], nextDoc.toString())
              }
              nextDoc.contents = nextDoc.createNode(missingFixableFields)
              return fixer.replaceTextRange([0, text.length], nextDoc.toString({ collectionStyle: 'block' }))
            }
          : undefined,
      })
    }

    for (const key of forbiddenFields) {
      const fieldTarget = resolveFieldTarget(key)
      if (!fieldTarget.check)
        continue
      if (!fieldTarget.local) {
        if (!Object.hasOwn(fieldTarget.data, key))
          continue
        context.report({
          loc: {
            start: context.sourceCode.getLocFromIndex(0),
            end: context.sourceCode.getLocFromIndex(0),
          },
          messageId: 'forbiddenFieldFound',
          data: { key },
        })
        continue
      }
      const node = doc.getIn([key], true) as YAMLScalar | YAMLMap | undefined
      if (!node)
        continue
      context.report({
        loc: {
          start: context.sourceCode.getLocFromIndex(node?.range?.[0] ?? 0),
          end: context.sourceCode.getLocFromIndex(node?.range?.[1] ?? 0),
        },
        messageId: 'forbiddenFieldFound',
        data: { key },
      })
    }

    for (const [key, value] of Object.entries(settings)) {
      const fieldTarget = resolveFieldTarget(key)
      if (!fieldTarget.check)
        continue
      if (isDeepEqual(fieldTarget.data[key], value))
        continue

      const actualValue = fieldTarget.data[key]
      const expectedStr = JSON.stringify(value)
      const actualStr = actualValue !== undefined
        ? JSON.stringify(actualValue)
        : 'undefined'

      if (!fieldTarget.local) {
        context.report({
          loc: {
            start: context.sourceCode.getLocFromIndex(0),
            end: context.sourceCode.getLocFromIndex(0),
          },
          messageId: 'settingMismatch',
          data: { key, expected: expectedStr, actual: actualStr },
        })
        continue
      }

      const node = doc.getIn([key], true) as YAMLScalar | YAMLMap | undefined

      if (!node) {
        if (parsed[key] != null) {
          throw new Error('Node should not be undefined')
        }

        // Node doesn't exist or has no range - insert at start of the file
        context.report({
          loc: {
            start: context.sourceCode.getLocFromIndex(0),
            end: context.sourceCode.getLocFromIndex(0),
          },
          messageId: 'settingMismatch',
          data: { key, expected: expectedStr, actual: actualStr },
          fix: autofix
            ? (fixer) => {
                const replacer = `\n${yaml.stringify({ [key]: value }, { collectionStyle: 'block' })}\n`
                return fixer.insertTextBeforeRange([0, 0], replacer)
              }
            : undefined,
        })
      }
      else {
        if (!node.range)
          throw new Error('Node range is not found')
        // Node exists with range - replace the value
        // Get the parent map to find the key-value pair
        const mapNode = doc.contents as unknown as YAMLMap | undefined
        let pairItem: { key: YAMLScalar, value: any } | undefined
        if (mapNode?.items) {
          for (const item of mapNode.items) {
            if (item.key && typeof item.key === 'object' && 'value' in item.key && item.key.value === key) {
              pairItem = item as any
              break
            }
          }
        }

        let startIndex = node.range[0]
        let endIndex = node.range[1]

        // If we found the pair item, try to get the full key-value range
        if (pairItem?.key?.range && pairItem?.value?.range) {
          // Get from start of key to end of value
          startIndex = pairItem.key.range[0]
          endIndex = pairItem.value.range[1]
        }

        context.report({
          loc: {
            start: context.sourceCode.getLocFromIndex(startIndex),
            end: context.sourceCode.getLocFromIndex(endIndex),
          },
          messageId: 'settingMismatch',
          data: { key, expected: expectedStr, actual: actualStr },
          fix: autofix
            ? (fixer) => {
                const replacer = `\n${yaml.stringify({ [key]: value }, { collectionStyle: 'block' })}\n`
                return fixer.replaceTextRange([startIndex, endIndex], replacer)
              }
            : undefined,
        })
      }
    }

    return {}
  },
})
