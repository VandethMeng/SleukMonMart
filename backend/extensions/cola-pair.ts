import type { BackendExtension } from '../src/extensions/types.ts'

/** Cola pair discount now lives in the promotions table so manager and admin can edit it. */
const extension: BackendExtension = {
  name: 'cola-pair',
  register() {}
}

export default extension
