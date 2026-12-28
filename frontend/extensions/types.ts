import type { ReactNode } from 'react'

export interface FrontendExtension {
  id: string
  slot: 'status' | 'panel'
  render: (lang: 'en' | 'km') => ReactNode
}
