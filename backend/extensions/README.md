# Backend extensions

Each `.ts` file in this folder is loaded at startup. Export a default object:

```ts
import type { BackendExtension } from '../src/extensions/types.ts'

const extension: BackendExtension = {
  name: 'my-extension',
  register(host) {
    host.addTender({ ... })
    host.addPromotion({ ... })
    host.addUiSlot({ ... })
    host.addRoute((app) => {
      app.get('/api/ext/my-extension', async () => ({ ok: true }))
    })
  }
}

export default extension
```

Prefix a file with `_` to keep it on disk without loading it. The core checkout does not need to change when a tender or promotion is added.
