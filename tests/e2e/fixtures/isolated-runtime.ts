// TEST-ONLY page script: runs the real isolated-world bridge inside the adapter
// fixture page. Bundled on demand by serve-fixture.mjs, never shipped.
import { installIsolatedBridge } from "../../../apps/extension/src/adapter/isolated-runtime"

void installIsolatedBridge(window, async () => undefined)
