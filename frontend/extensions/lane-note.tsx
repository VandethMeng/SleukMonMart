import type { FrontendExtension } from './types'

const extension: FrontendExtension = {
  id: 'lane-note',
  slot: 'status',
  render: (lang) => <span className="ext-chip">{lang === 'km' ? 'ផ្លូវបន្ថែម' : 'Lane extension'}</span>
}

export default extension
