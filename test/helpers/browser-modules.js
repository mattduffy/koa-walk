/**
 * @summary Node module resolve hook so browser modules in public/j can be imported in tests.
 * @description In the browser, /j/calories.js is served by the app from the
 * @mattduffy/calories package (see src/index.js getCaloriesJs).  Map that import to the
 * package when public/j modules are loaded by node.
 * Register with: register('./test/helpers/browser-modules.js', import.meta.url)
 * @file test/helpers/browser-modules.js
 */

/* eslint-disable-next-line import-x/prefer-default-export */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === './calories.js' && context.parentURL?.includes('/public/j/')) {
    return nextResolve('@mattduffy/calories', context)
  }
  return nextResolve(specifier, context)
}
