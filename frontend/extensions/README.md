# Frontend extensions

Add a `.tsx` file in this folder that default-exports a `FrontendExtension`. The cashier status bar renders every `status` slot. Prefix the filename with `_` to disable it.

The tender buttons themselves come from the backend catalog at `GET /api/extensions`, so a new payment method appears after the backend plugin is loaded.
