import type { FrontendExtension } from './types'

const modules = import.meta.glob('./*.tsx', { eager: true }) as Record<string, { default?: FrontendExtension }>

export const frontendExtensions: FrontendExtension[] = Object.entries(modules)
  .filter(([path]) => !path.includes('/_'))
  .map(([, mod]) => mod.default)
  .filter((ext): ext is FrontendExtension => Boolean(ext))
