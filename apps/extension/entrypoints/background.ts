import {
  BackgroundRequestSchema,
  PartInfoRequestSchema,
  StorageRequestSchema,
} from "../../../packages/shared/src/index"
import { createPartInfoService, thumbnailsEnabled } from "../src/parts/part-info"
import { createPlayerWindowManager, dispatchLifecycleRequest } from "../src/player/window-manager"
import { createShareImportHandler, type ShareImportSender } from "../src/share/import-handler"
import {
  createShareManagementHandler,
  type ShareManageSender,
} from "../src/share/management-handler"
import {
  createBrowserStorageDriver,
  createLocalRepository,
  handleStorageMessage,
} from "../src/storage"
import { authorizeStorageRequest } from "../src/storage/authorization"
import { createTransientStore } from "../src/storage/transient"

export default defineBackground(() => {
  const driver = createBrowserStorageDriver(browser.storage.local)
  const repository = createLocalRepository({
    driver,
    now: () => new Date().toISOString(),
    newId: () => crypto.randomUUID(),
  })
  const transient = createTransientStore(driver)
  const windows = createPlayerWindowManager({
    tabs: {
      get: (tabId) => browser.tabs.get(tabId),
      query: (query) => browser.tabs.query(query),
      update: (tabId, props) => browser.tabs.update(tabId, props),
      create: (props) => browser.tabs.create(props),
      remove: (tabId) => browser.tabs.remove(tabId),
      sendMessage: (tabId, message) => browser.tabs.sendMessage(tabId, message),
    },
    windows: {
      get: (windowId) => browser.windows.get(windowId),
      create: (props) => browser.windows.create(props),
    },
    readTransient: transient.read,
    writeTransient: transient.write,
    windowMode: async () => (await repository.readPublic()).preferences.windowMode,
    newOwnerToken: () => crypto.randomUUID(),
  })

  const parts = createPartInfoService({
    driver,
    fetchImpl: (input, init) => fetch(input, init),
    now: () => Date.now(),
  })

  // Task 22: Firefox ≥140 surfaces the built-in data-collection consent layer
  // through browser.permissions (getAll().data_collection /
  // request({data_collection})). Chrome and older Firefox lack the key — the
  // persisted in-extension decision then gates Share traffic alone.
  const dataPermissions = {
    getAll: () =>
      browser.permissions.getAll() as Promise<{
        data_collection?: readonly string[]
      }>,
    request: (permissions: { readonly data_collection: readonly string[] }) =>
      browser.permissions.request(permissions as Parameters<typeof browser.permissions.request>[0]),
  }

  // Share import (task 17): the share-site content-script relay forwards only
  // {shareId, requestId}; this handler re-validates sender origin/frame/tab,
  // debounces repeats, opens the extension-owned confirmation window, fetches
  // the fixed API origin itself, and commits fresh local ids on confirm.
  const shareImport = createShareImportHandler({
    repository,
    driver,
    extensionId: browser.runtime.id,
    extensionOrigin: new URL(browser.runtime.getURL("/")).origin,
    dataPermissions,
    openConfirmation: async (token) => {
      const url = browser.runtime.getURL(`/import.html?t=${token}`)
      try {
        await browser.windows.create({ url, type: "popup", width: 480, height: 620 })
      } catch {
        // Popup windows are unsupported on some surfaces — fall back to a tab.
        await browser.tabs.create({ url, active: true })
      }
    },
  })

  // Share publication management (task 15): the options page sends intent
  // messages; the handler re-verifies the privileged sender surface, owns all
  // Share API traffic (fixed origin, credentials omitted) and writes vault
  // records through the repository. Content scripts and pages get `forbidden`.
  const shareManage = createShareManagementHandler({
    repository,
    driver,
    extensionId: browser.runtime.id,
    extensionOrigin: new URL(browser.runtime.getURL("/")).origin,
    dataPermissions,
  })

  // Single message router: storage envelopes go to the repository (the only
  // persistent writer); share-import envelopes go to the import handler;
  // share-manage envelopes go to the management handler; lifecycle envelopes
  // go to the window manager. Anything else returns undefined so other
  // listeners are not broken.
  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if (StorageRequestSchema.safeParse(message).success) {
      return handleStorageMessage(message, sender, {
        repository,
        transient,
        extensionId: browser.runtime.id,
      })
    }
    const importReply = shareImport(message, sender as ShareImportSender)
    if (importReply !== undefined) return importReply
    const manageReply = shareManage(message, sender as ShareManageSender)
    if (manageReply !== undefined) return manageReply
    const partInfo = PartInfoRequestSchema.safeParse(message)
    if (partInfo.success) {
      // Extension pages only, and only while the user has thumbnails on.
      if (authorizeStorageRequest(sender, "vault", browser.runtime.id).kind === "denied")
        return undefined
      return repository
        .readPublic()
        .then((state) =>
          thumbnailsEnabled(state.preferences) ? parts.get(partInfo.data.partIds) : {},
        )
    }
    const lifecycle = BackgroundRequestSchema.safeParse(message)
    if (lifecycle.success) return dispatchLifecycleRequest(lifecycle.data, windows)
    return undefined
  })

  browser.tabs.onRemoved.addListener((tabId, removeInfo) => {
    void windows.onTabRemoved(tabId, removeInfo.isWindowClosing)
  })
  browser.windows.onRemoved.addListener((windowId) => {
    void windows.onWindowRemoved(windowId)
  })

  // Service-worker restart: rebuild the player singleton from the transient
  // envelope — never from legacy dop_playback/dop_player_window keys.
  void windows.recover()
})
