import { Plugin } from "@opencode/plugin"

/**
 * The desktop app only loads a config plugin's GUI when the plugin itself is active, so this no-op server part keeps
 * the plugin registered. Everything the user sees lives in the `./gui-experimental` part.
 */
export default Plugin.define({
  id: "opencode-pr-workbench",
  setup() {},
})
