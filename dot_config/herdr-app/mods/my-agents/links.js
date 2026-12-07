// A link, in the browser of the system.
//
// The app's own way to open a link (cx.open_url) leaves it closed when a browser is already
// running: the link is nowhere. xdg-open hands it to the browser that is open, so that is
// what is done here. The app's way is the second one, for the machines where xdg-open is not
// there. The same as the panel of the git opens a link (`git-panel-gpt/links.js`).
import { exec } from "herdr";

export async function openLink(url, cx) {
  if (!/^https?:\/\//.test(String(url ?? ""))) return;
  try {
    const done = await exec("xdg-open", [url]);
    if (!done || done.code) cx.open_url(url);
  } catch {
    cx.open_url(url);
  }
}
