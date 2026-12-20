# Security policy

## Supported versions

Only the latest released version receives security fixes.

| Version | Supported |
|---|---|
| Latest release (currently 1.1.x; 1.2.x once released) | Yes |
| Older releases | No |

## Reporting a vulnerability

Please report vulnerabilities **privately**. Do not open a public issue.

1. Go to the **Security** tab of this repository.
2. Choose **Report a vulnerability** (GitHub Security Advisories).
3. Describe the problem, the browser and extension version, and the steps to reproduce it.

We aim to acknowledge a report within 7 days and to publish a fix or a
mitigation as soon as we reasonably can. You will be credited in the advisory
unless you prefer not to be.

## What is in scope

* Code in this repository that runs inside the extension (service worker,
  offscreen document, content script, popup).
* Ways a web page could read the extension's settings, translation cache or a
  saved API key, or make the extension take actions the user did not ask for.
* Ways translated or OCR text could be turned into script injection in a page.

Out of scope: vulnerabilities in Chrome itself, in Google's translation
service, or in the bundled third-party libraries. Report those upstream; we
will update the bundled copy once a fix is released.

## Things worth knowing

* An optional Google Cloud Translation API key is stored unencrypted in
  `chrome.storage.local`, like all extension settings. Use a key that is
  restricted to the Cloud Translation API.
* The extension requests access to all sites so it can translate any page. See
  [PRIVACY.md](PRIVACY.md) for exactly what is sent where.
