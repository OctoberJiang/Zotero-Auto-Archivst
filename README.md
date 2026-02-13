# Zotero Auto Archivst

A Zotero plugin to help classify and archive papers automatically.

## Features

- Multi-provider authentication metadata + secure local secret storage
  - Providers: Claude, CodeX/OpenAI, Gemini
  - Methods: API Key, OAuth Token, GUI mode
  - Secret storage uses Zotero/Firefox Login Manager (OS-backed encrypted storage)
  - OAuth flow: Authorization Code + PKCE (save OAuth config, start auth in browser, paste redirect URL/code, exchange token)
- Category visibility
  - Show existing Collections and Tags in current library
- Smart classification (multi-select)
  - By year: add `Year/<YYYY>` tag
  - By journal: add `Journal/<journal>` tag
  - By research direction:
    - Prefer existing directions from current categories
    - If new direction appears, ask for user confirmation before creating `Direction/<name>` tags
  - Classification mode is user-configurable and persisted
- Tag manager
  - List all existing tags
  - Batch delete selected tags
  - Delete all tags in current library
- Minimal modern control panel UI inside Zotero

## Install (development)

1. Keep this folder as an unpacked extension source.
2. Package as `.xpi` (zip all files in this directory).
3. In Zotero 7, install add-on from file.
4. Open Zotero and use menu: `Tools -> Auto Archivst`.

## Notes

- `GUI` auth mode intentionally does not store secret.
- `Classify Selected Items` from the menu uses your saved mode options (not forced year/journal anymore).
- AI classification is best-effort. If API call fails, plugin falls back to local rule-based direction classification.
- Network access must be available in Zotero runtime for provider API calls.
