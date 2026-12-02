// @ts-check
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import clearModule from 'clear-module'
import { createJiti } from 'jiti'
// @ts-ignore
import { generateRules as generateRulesFallback } from 'tailwindcss-v3/lib/lib/generateRules'
// @ts-ignore
import { createContext as createContextFallback } from 'tailwindcss-v3/lib/lib/setupContextUtils'
import resolveConfigFallback from 'tailwindcss-v3/resolveConfig'
import type { RequiredConfig } from 'tailwindcss-v3/types/config.js'
import type { UnifiedApi } from '../types'
import { bigSign } from '../utils'

interface LegacyTailwindContext {
  tailwindConfig: {
    prefix: string | ((selector: string) => string)
  }

  getClassOrder?: (classList: string[]) => [string, bigint | null][]

  layerOrder: {
    components: bigint
  }
}

interface GenerateRules {
  (classes: Iterable<string>, context: LegacyTailwindContext): [bigint][]
}

function prefixCandidate(context: LegacyTailwindContext, selector: string): string {
  let prefix = context.tailwindConfig.prefix
  return typeof prefix === 'function' ? prefix(selector) : prefix + selector
}

export async function loadV3(pkgDir: string | null, jsConfig: string | null): Promise<UnifiedApi> {
  let createContext = createContextFallback
  let generateRules: GenerateRules = generateRulesFallback
  let resolveConfig = resolveConfigFallback
  let tailwindConfig: RequiredConfig = { content: [] }

  try {
    if (pkgDir) {
      resolveConfig = require(path.join(pkgDir, 'resolveConfig'))
      createContext = require(path.join(pkgDir, 'lib/lib/setupContextUtils')).createContext
      generateRules = require(path.join(pkgDir, 'lib/lib/generateRules')).generateRules
    }
  } catch {}

  try {
    if (jsConfig) {
      clearModule(jsConfig)
      let jiti = createJiti(import.meta.url, {
        moduleCache: false,
        fsCache: false,
        interopDefault: true,
      })
      let url = pathToFileURL(jsConfig)
      tailwindConfig = await jiti.import<RequiredConfig>(url.href, { default: true })
    }
  } catch (err) {
    console.error(`Unable to load your Tailwind CSS v3 config: ${jsConfig}`)
    throw err
  }

  // suppress "empty content" warning
  tailwindConfig.content = ['no-op']

  // Create the context
  let resolvedConfig = resolveConfig(tailwindConfig)
  let context: LegacyTailwindContext = createContext(resolvedConfig)

  // Polyfill for older Tailwind CSS versions
  function getClassOrderPolyfill(classes: string[]): [string, bigint | null][] {
    // A list of utilities that are used by certain Tailwind CSS utilities but
    // that don't exist on their own. This will result in them "not existing" and
    // sorting could be weird since you still require them in order to make the
    // host utitlies work properly. (Thanks Biology)
    let parasiteUtilities = new Set([
      prefixCandidate(context, 'group'),
      prefixCandidate(context, 'peer'),
    ])

    let classNamesWithOrder: [string, bigint | null][] = []

    for (let className of classes) {
      let order: bigint | null =
        generateRules(new Set([className]), context).sort(([a], [z]) => bigSign(z - a))[0]?.[0] ??
        null

      if (order === null && parasiteUtilities.has(className)) {
        // This will make sure that it is at the very beginning of the
        // `components` layer which technically means 'before any
        // components'.
        order = context.layerOrder.components
      }

      classNamesWithOrder.push([className, order])
    }

    return classNamesWithOrder
  }

  context.getClassOrder ??= getClassOrderPolyfill

  // Tailwind CSS v3 remembers every unit used by an arbitrary `min-*` or `max-*`
  // variant for the lifetime of a context, and rejects those variants once it
  // has seen more than one unit. Sort such class lists in a fresh context so
  // their order doesn't depend on which class lists were sorted before.
  let arbitraryMinMaxVariant = /(?:^|:)(?:min|max)-\[/

  return {
    getClassOrder: (classList: string[]) => {
      if (classList.some((className) => arbitraryMinMaxVariant.test(className))) {
        let isolated: LegacyTailwindContext = createContext(resolvedConfig)
        if (isolated.getClassOrder) return isolated.getClassOrder(classList)
      }

      return context.getClassOrder
        ? context.getClassOrder(classList)
        : getClassOrderPolyfill(classList)
    },
  }
}
