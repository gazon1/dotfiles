// Writes down the keymap the running app made of keys.json, so the tests can check the
// shortcuts against the app's own answer and not only against the file we wrote.
//
// Copy this folder into the app's own mods, open it, and take the file it wrote:
//
//   cp -r docs/tests/keyprobe ~/.config/herdr-app/mods/keyprobe
//   herdr-app do mod.open:keyprobe
//   cp /tmp/herdr-keys-*.json docs/tests/fixtures/herdr-keys.json
//   rm -r ~/.config/herdr-app/mods/keyprobe
import { View, div } from "gpui-kit";
import { keys, writeTextFile } from "herdr";

export default class KeyProbe extends View {
  init(_props, cx) {
    const at = "/tmp/herdr-keys-" + Date.now() + ".json";
    writeTextFile(at, JSON.stringify(keys() ?? [], null, 2), null).catch(() => {});
    this.at = at;
  }

  render() {
    return div().child("key probe");
  }
}
