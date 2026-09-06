# Hackabacus Installer Downloads

Place your installer files in this directory:

- `HackabacusSetup.exe` — Windows installer

These files are served via Vercel rewrites:
- hackabacus.com/download/windows → downloads/HackabacusSetup.exe

The download page is at hackabacus.com/download

## Mac release availability

The Mac download is disabled by default. It is enabled only when the site can fetch and validate:

`https://zqfgy3elexr444hc.public.blob.vercel-storage.com/mac/version.json`

The manifest must describe a native-accepted stable release (`schemaVersion: 1`, `platform: "mac"`, `channel: "stable"`, and `nativeAcceptance: true`). Its HTTPS artifact URL must use the same Blob host under `/mac/releases/`. The site also requires a valid semantic version, SHA-256 checksum, minimum macOS and Office versions, release notes, and the 40-character Windows commit reviewed through.

If fetching or validation fails, the Mac button has no `href` and the last Windows download remains unchanged.
