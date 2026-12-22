# Writing an app

An app is a folder of ordinary web files with an `app.json`. Zip the folder, or put it on GitHub,
and install it from App Store. `samples/` has two small ones to copy from.

```json
{
  "id": "word-count",
  "name": "Word Count",
  "version": "1.0",
  "author": "You",
  "description": "Counts words in a file.",
  "icon": "icon.svg",
  "entry": "index.html",
  "width": 500,
  "height": 400,
  "permissions": []
}
```

Only `id` (a–z, 0–9 and `-`) and `name` are required. `entry` is `index.html` unless you say
otherwise. The icon can be SVG, PNG, JPEG or WebP. Installing an app with the same `id` updates it
and keeps its data. The limits are 25 MB zipped and 100 MB unpacked.

Use relative addresses for your own files. Load the SDK to talk to the desktop:

```html
<script src="/app-sdk.js"></script>
<script>
  async function count() {
    const file = await myserver.files.open();
    if (!file) return; // cancelled
    const words = (await file.blob.text()).split(/\s+/).filter(Boolean).length;
    myserver.notify(`${file.name}: ${words} words`);
  }
</script>
```

## What the SDK offers

Everything returns a promise. A request that isn't allowed is rejected with an error.

| Call | Needs | What it does |
| --- | --- | --- |
| `storage.get(key)`, `set(key, value)`, `remove(key)`, `keys()` | | Keeps small settings, up to 5 MB in all. Values are anything JSON can hold. |
| `files.open()` | | The person picks a file. Gives `{name, path, blob}`, or `null` if they cancel. |
| `files.save(name, contents)` | | The person picks a name in Documents. Gives `{name, path}` or `null`. |
| `files.read(path)` | `files:read` | Gives a `Blob`. |
| `files.write(path, contents)` | `files:write` | Creates or replaces a file. |
| `files.list(path)` | `files:read` | Lists a folder; `''` is the home folder. |
| `notify(text)` | | Shows a short message. |
| `setTitle(text)` | | Changes the window's title. |
| `theme()` | | Gives `{dark, accent}`. |

Include `app-sdk.js` even if you use none of these: it also tells the desktop someone is there, so the
screen doesn’t lock while your app is in use. `notify` follows the notification settings, and people can take
back a permission in Settings, so handle a call being refused.

Contents can be text, a `Blob` or bytes. Files the person opened or saved with a picker can be read
and written again without a permission until the window closes.

The `network` permission lets an app load things from other `https:` addresses and open new tabs.

## What apps can't do

Apps run in a sandboxed frame with an origin of their own. They can't see the desktop, your
session, other apps or the server's API. `localStorage`, cookies and IndexedDB don't work there, so
use `storage`. Frames inside an app are blocked too.

Without `network`, the browser blocks an app's requests to other sites. Browsers aren't airtight
about this (WebRTC is a known gap), so only give `files:read` to an app you trust.
