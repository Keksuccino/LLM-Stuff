// Resolves the mod's extensionless relative imports to the transpiled .js files.
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
      return next(`${specifier}.js`, context)
    }
    return next(specifier, context)
  },
})
