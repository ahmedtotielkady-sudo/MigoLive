# Migo Live Workbench

This repository includes a browser-based VS Code environment configuration for GitHub Codespaces.

## Start the workbench

1. Open the repository on GitHub.
2. Select **Code** → **Codespaces** → **Create codespace on feat/migo-live-workbench-2026-12-10** (or the branch containing this setup).
3. Wait for VS Code in the browser to finish loading.
4. Open the integrated terminal and run:

```bash
npm run dev:preview
```

5. Open the **Ports** panel and open port **4173**. The preview watches the repository files and refreshes when HTML, CSS, or JavaScript changes are saved.
6. Keep the editor open and place the preview in another browser window/tab. On Android, use split-screen with the editor browser and preview browser.

## Important notes

- The preview serves the current repository root `index.html`; it does not build an APK.
- Frontend changes to the web UI can be previewed quickly. Native Android changes (manifest, Kotlin, plugins, signing) still require an Android build.
- Backend-dependent features need the relevant backend running or a configured test server.
- Work on a feature branch and open a pull request. Do not edit `main` directly.
- Never put production secrets or database credentials in browser-visible frontend files.
