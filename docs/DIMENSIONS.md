# Dimensions

Open **Work → Dimensions** to browse local projects. A folder at `workspace/dimensions/<project>` can contain nested Dimension folders. Each folder with an `index.html` is a previewable Dimension. Chat and live text transcripts refer to the same folder.

Choose **Open preview** from the project library or open the artifact in its chat. Use the eye button to preview the project and **Code** to inspect its files.

## Agent workflow

- A local chat agent can post a complete HTML draft in a fenced code block. The opening line contains three backticks followed by `dimension project/name`. The owner can save and open it from the card. Revisions use the same path and require confirmation before replacing the current entry page.
- A linked agent needs **Build and inspect Dimensions**. Its signed orientation describes the list, read, write, and preview operations. It can link a saved project in chat with `[[dimension:project/name]]` on a line by itself. A linked agent with browser controls can use a short-lived preview URL to inspect the rendered project.
- Browser projects can bundle CSS, scripts, and local assets. Use `await window.dimensionStorage.load()` and `await window.dimensionStorage.save(value)` for a JSON document stored per project in the current browser. Preview and Code show the same files. Reload a preview to load new source after a revision.

## Preview boundary

Preview code gets an opaque browser origin and a file URL scoped to the selected project. The preview permits local bundled resources and scripts. It has no HexiGrid session access, parent DOM access, or outbound fetch. Direct inspection URLs omit the owner's browser storage. Native project execution, collaborative invitations, and cloud sync are separate work.

Looked at Open WebUI's current [Artifacts design](https://github.com/open-webui/docs/blob/main/docs/features/chat-conversations/chat-features/code-execution/artifacts.md) and its [current repository license](https://github.com/open-webui/open-webui/blob/main/LICENSE), main branch reviewed November 23, 2026. HexiGrid uses the standard [HTML iframe sandbox](https://html.spec.whatwg.org/multipage/iframe-embed-object.html) and its existing Workspace storage and policy. No upstream code was copied or bundled.
