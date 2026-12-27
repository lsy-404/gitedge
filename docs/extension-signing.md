# Browser extension signing

In the signing center, open **Sign a file → Browser extension**. Select an extension ZIP and an RSA PKCS8 PEM private key. For a password-protected key (PBES2, PBKDF2 and AES-CBC), enter the password when the field appears. The key can stay encrypted on disk. The browser signs and verifies the package with Web Crypto, then offers the CRX, public key and derived CRX key ID for download. The key ID can differ from a store item ID. GitEdge does not upload or persist the inputs. Keep a secure backup of the key for future updates.

The ZIP must contain a Manifest V3 `manifest.json` at its root. ZIPs are limited to 32 MiB, 4,096 entries and 128 MiB of uncompressed content. The manifest is limited to 1 MiB. Encrypted, ZIP64, unsafe-path, overlapping and corrupt archives are rejected.

Submit the original ZIP to Microsoft Edge Add-ons and to the Chrome Web Store unless the Chrome item has opted in to Verified CRX Uploads. For Verified CRX Uploads, register the matching public key and submit the resulting CRX. Self-hosted installation depends on the browser and enterprise policies. A self-signed CRX does not contain a web-store signature.

See [Chrome Verified CRX Uploads](https://developer.chrome.com/docs/webstore/update), [Edge extension hosting](https://learn.microsoft.com/microsoft-edge/extensions/publish/hosting-and-updating), [Chromium CRX3 format](https://chromium.googlesource.com/chromium/src/+/HEAD/components/crx_file/crx3.proto).
