# Install ScreenText Translate

ScreenText Translate is **free and open source** ([MIT license](../LICENSE)). It is not on the Chrome Web Store, so you install it from a `.zip` file using Chrome's **Developer mode**. It takes about 2 minutes and you only do it once.

Works in Chrome 116 or later, and in other Chromium browsers (Microsoft Edge, Brave).

| Browser | Extensions page |
|---|---|
| Google Chrome | `chrome://extensions` |
| Microsoft Edge | `edge://extensions` |
| Brave | `brave://extensions` |

The steps are the same in all three. Edge calls the toggle **Developer mode** in the left sidebar instead of the top right.

---

## 1. Download

1. Go to the [latest release](https://github.com/Armansiddiqui9/ScreenText-Translate/releases/latest).
2. Under **Assets**, download `screentext-translate-v<version>.zip`.
   Do not use "Source code (zip)" unless you want the whole repository (see the note at the end of step 4).

## 2. Unzip to a permanent folder

Chrome does not copy the extension. It reads it from the folder you choose, every time the browser starts. **If you delete or move that folder, the extension stops working.** So pick a place that will stay, for example `Documents\Extensions\ScreenText-Translate` or `~/Extensions/ScreenText-Translate`, not Downloads or the Desktop.

* **Windows:** right-click the zip, choose **Extract All...**, pick your permanent location, and click **Extract**. (Don't open the zip and drag files out of it, and don't load straight from inside the zip.)
* **macOS:** double-click the zip. Then move the resulting folder to its permanent home.
* **Linux:** `unzip screentext-translate-v<version>.zip -d ~/Extensions/ScreenText-Translate`

Open the folder. You should see `manifest.json`, `background.js`, `popup.html`, an `icons` folder and more. That is the folder you will load.

## 3. Turn on Developer mode

1. Open a new tab and go to `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Switch on **Developer mode** (toggle in the top right).

## 4. Load the extension

1. Click **Load unpacked**.
2. Select the folder that **directly contains `manifest.json`**, then click **Select Folder** (Windows) or **Open** (macOS).
3. **ScreenText Translate** appears in your extension list.

Common mistakes:

* Selecting the `.zip` file. Chrome can't load a zip; unzip it first.
* Selecting the **parent** folder, or a folder that only contains another folder. Open the folder you picked: if you don't see `manifest.json` right there, go one level in (or out) until you do.
* If you downloaded "Source code (zip)" from GitHub, the extension is the folder inside it that contains `manifest.json`.

## 5. Pin it

Click the **puzzle-piece icon** in the toolbar, find **ScreenText Translate**, and click the **pin** next to it. The icon now stays on your toolbar.

## 6. Reload open tabs

Tabs that were already open before you installed don't have the extension yet. Reload them (F5 / Cmd+R). Clicking the popup on a tab also activates the extension there.

## 7. First use

1. Open any web page in another language.
2. Press <kbd>Alt</kbd>+<kbd>T</kbd> (or click the toolbar icon, then **Translate this page**) to translate the page. Press it again to restore the original.
3. Press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> and drag a box over anything on screen (an image, a video frame, a PDF) to translate the text inside it. On ChromeOS use <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>.
4. In the popup, choose the **To** language you want to read. Right-click menus also offer **Translate selected text** and **Translate text in this image**.

More on features and settings is in the [README](../README.md).

## Privacy in short

OCR (reading text from images) runs on your computer, and screenshots never leave it. Only the text to be translated is sent to Google's translation service. No accounts, analytics or telemetry. Details: [PRIVACY.md](../PRIVACY.md).

---

## Update to a new version

Extensions loaded this way do not update themselves. To update:

1. Download the new zip from the [latest release](https://github.com/Armansiddiqui9/ScreenText-Translate/releases/latest).
2. Close nothing; just unzip it and **copy its contents over your existing folder**, replacing files when asked. (Or delete the old folder's contents first, then copy the new ones in. Keep it at the same path.)
3. Go to `chrome://extensions` and press the **reload** arrow on the ScreenText Translate card.
4. Reload your open tabs.

Your settings are kept.

## Uninstall

1. Go to `chrome://extensions`.
2. Click **Remove** on the ScreenText Translate card and confirm.
3. You can now delete the folder.

---

## Troubleshooting

**"Manifest file is missing or unreadable" / "Could not load manifest"**
You selected the wrong folder. Pick the folder that directly contains `manifest.json` (not its parent, not the zip). If the folder was moved or the zip was only partly extracted, extract it again.

**I can't turn on Developer mode, or it's greyed out ("managed by your organization")**
Your browser is managed by an administrator (work or school computer), who has disabled unpacked extensions. You'll need to ask them, or use a personal browser profile on a personal device.

**A popup on startup says "Disable developer mode extensions"**
Chrome shows this every time it starts when a Developer-mode extension is installed. It is normal and does not mean the extension is unsafe. Click **X** or click elsewhere to dismiss it, and do **not** click "Disable". It reappears on each launch; that is a Chrome limitation for extensions installed outside the Web Store.

**The extension disappeared or says it's corrupted after a restart**
The folder was moved, renamed or deleted. Put it back, or remove the extension and load the folder again from its new location.

**Nothing happens on a page**
Reload the tab. If that doesn't help, press the reload arrow on the extension card at `chrome://extensions`, then reload the tab.

**It doesn't work on some pages**
Chrome blocks all extensions on `chrome://` pages, the Chrome Web Store, and its built-in PDF viewer. For PDFs and similar pages, use area select (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>), which reads what's on screen. Local `file://` pages need **Allow access to file URLs**, and Incognito needs **Allow in Incognito**, both on the extension's **Details** page.

**A keyboard shortcut does nothing or conflicts with another extension**
Open `chrome://extensions/shortcuts` (`edge://extensions/shortcuts`, `brave://extensions/shortcuts`) and set the shortcuts for ScreenText Translate.

**"Translation service answered 429"**
Google's free endpoint is throttling you. Wait a minute, or add your own Google Cloud Translation API key under **Advanced** in the popup.

Still stuck? [Open an issue](https://github.com/Armansiddiqui9/ScreenText-Translate/issues).
