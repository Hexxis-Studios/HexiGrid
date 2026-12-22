# Third-party notices

## DeskDive

HexiGrid uses the local desktop library from [DeskDive 0.4.2](https://github.com/lymvista/DeskDive/tree/d05fa9a9a4c071d33da37b86f848d7123b40ce1e) under its [MIT license](integrations/deskdive/LICENSE-MIT). Copyright © 2026 DeskDive contributors. HexiGrid provides the adapter, permission checks, and packaging. Desktop distributions include the Rust dependency notices alongside the helper in `integrations/deskdive/bin/<platform-architecture>/NOTICES.txt`.

## Dot HTTPS relay

The optional Dot connection uses [ssh2 1.17.0](https://github.com/mscdex/ssh2/tree/v1.17.0) under the MIT license. Its notice is included in `node_modules/ssh2/LICENSE`. HexiGrid follows the public address derivation in [xmit-dev/srv.us](https://github.com/xmit-dev/srv.us/tree/c153c354fbb622dfa786e73e8f767e50449ba8d1) under 0BSD. It uses the published service protocol and does not bundle its backend.

The [relay operator](https://docs.srv.us/) terminates HTTPS and can see connection metadata and requests to the public client and enrollment endpoints. Link content has separate application encryption. The desktop API stays on the PC. The address comes from a per-workspace key held in the OS vault. Availability depends on the service, network access and HexiGrid remaining open.

## Desktop engine dependencies

The Windows installer includes the engine under `resources/engine`. Most npm packages keep their own notices in `node_modules`. The following entries explain where to find notices for packages that ship without a separate license file in their own directory.

| Component | Notice |
| --- | --- |
| @lit-labs/ssr-dom-shim 1.6.0 | [BSD-3-Clause](docs/licenses/lit-ssr-dom-shim-1.6.0-BSD-3-Clause.txt) from [Lit](https://github.com/lit/lit/blob/20afabd3c5bfd49fdcdf1b8518e05c7f99a46db6/LICENSE). Individual source files retain their copyright headers. |
| werift 0.24.4 | [MIT](docs/licenses/werift-0.24.4-MIT.txt) from the [published revision](https://github.com/shinyoshiaki/werift-webrtc/blob/b530e6270b05ff9f9e8bdae8ea8025aca005d028/LICENSE). |
| onnxruntime-node and onnxruntime-common 1.30.0, onnxruntime-web 1.31.0-dev.20260914-8d85527a0 and its nested common 1.31.0-dev.20260911-2a43ec07e | [MIT](docs/licenses/onnxruntime-MIT.txt) from [Microsoft](https://github.com/microsoft/onnxruntime/blob/v1.30.0/LICENSE), identical for the [web](https://github.com/microsoft/onnxruntime/blob/8d85527a0/LICENSE) and [common](https://github.com/microsoft/onnxruntime/blob/2a43ec07e/LICENSE) revisions. |
| @napi-rs/canvas-win32-x64-msvc 1.1.1 | MIT, included with the matching @napi-rs/canvas package in its LICENSE file. |
| growly 1.3.0 and isarray 1.0.0 | Each package includes its MIT notice in README.md. |
| guid-typescript 1.0.9 | The [npm package](https://www.npmjs.com/package/guid-typescript/v/1.0.9) lists author nicolas and ISC. The package does not include a separate copyright notice. The [ISC reference](docs/licenses/ISC-reference.txt) comes from [SPDX 3.27.0](https://github.com/spdx/license-list-data/blob/v3.27.0/text/ISC.txt). |

The desktop engine includes @modelcontextprotocol/client 2.4.0 and @modelcontextprotocol/ext-tasks 0.2.3. The client's LICENSE file describes the transition to Apache-2.0 and the MIT terms that continue to apply to earlier contributions. The tasks extension includes its own Apache-2.0 license.

## Chat emoji catalog

The offline reaction picker derives its Unicode emoji, English search labels, skin tones, and text emoticons from [Emojibase Data 17.0.0](https://github.com/milesj/emojibase/releases), Copyright (c) 2017–2019 Miles Johnson, under the MIT license. HexiGrid provides the picker and additional text emotes. The original license is in `public/licenses/emojibase.txt`.

## Connection marks

HexiGrid displays provider marks only to identify the associated connection; the marks belong to their respective owners and do not imply endorsement. The monochrome OpenCode, Claude, Claude Code, Anthropic, Google Gemini, Google Drive, Hugging Face, Ollama, LM Studio, and Meta paths are from [Simple Icons](https://github.com/simple-icons/simple-icons) 16.39.0 (the collection is CC0-1.0; individual marks remain subject to their owners' rights and guidelines). The OpenAI mark is from the [OpenAI Cookbook](https://github.com/openai/openai-cookbook/blob/45bd8db2a1c514ecf7315306d2e7085d6036489a/examples/agents_sdk/deployment_manager/frontend/src/openai-logomark.svg) and follows [OpenAI's design guidelines](https://openai.com/brand/). The Grok mark uses the glyph paths from [Grok's own favicon](https://grok.com/images/favicon.svg). The iLands wordmark is from [iLands' website](https://ilands.ai/brand/ilands-wordmark.png), SHA-256 `c69ad2080df8de4d42f279d252e22b290162ad456c34b8ebd86acea3e186ce94`. Marks are bundled locally and rendered in a single theme-aware foreground color; no connection data is sent to an image service.

The Connections sidebar and directory also bundle official product icons for [ChatGPT](https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/favicon.6a33781f61.svg), [Cursor](https://cursor.com/marketing-static/favicon-light.svg), [DeepSeek](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/main/docs/_logo%20svg/ICON.svg), [Google Drive](https://developers.google.com/workspace/drive/api/guides/branding), [Hermes Agent](https://hermes-agent.nousresearch.com/), [iLands](https://ilands.ai/), [MCP](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/favicon.svg), [Muse](https://muse.ai/images/favicon/app-squiggle.svg), [Tailscale](https://tailscale.com/favicon.svg), and [Z.ai](https://docs.z.ai/). ChatGPT Dots uses the ChatGPT product mark. The bundled copies retain the source artwork and its colors.

## HexOS Browser guest application

HexOS Browser uses the official Electron 45.4.1 Linux x64 runtime (MIT), which bundles Chromium (BSD-3-Clause and component licenses). The browser frame is HexiGrid code; the upstream runtime is downloaded into a temporary HexOS image build directory and its `LICENSE` and `LICENSES.chromium.html` files ship in the guest image. No games, ROMs, emulator cores, BIOS files, or console firmware are included. See [browser provenance and integration notes](integrations/hexos/browser/UPSTREAM.md).

## Optional expressive voices

The optional expressive voice pack uses the pinned [Supertonic 3 Transformers model](https://huggingface.co/open-world-group/Supertonic-3-ONNX/tree/0642207fc25f1a390cde0d7a4536de477d372b4a) under OpenRAIL-M. Models are fetched directly when the owner enables them. HexiGrid runs inference with Transformers.js 4.3.0 (Apache-2.0) and ONNX Runtime Web 1.31.0-dev.20260914-8d85527a0 (MIT). See [speech runtime notices](public/expressive-voice-notices.txt).

## Local call speech detection

HexiGrid reuses the separately installed [whisper.cpp](https://github.com/ggml-org/whisper.cpp) speech-segment detector (inspected 1.9.4) and [Silero VAD](https://github.com/snakers4/silero-vad) v5.1.2, both MIT licensed. The 885098-byte converted model comes from ggml-org/whisper-vad revision `9ffd54a1e1ee413ddf265af9913beaf518d1639b`, SHA-256 `29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf`; first preparation downloads only these pinned weights. Subsequent calls work offline. No microphone audio goes to that source. Complete license texts are retained in `docs/licenses/silero-vad-v5.1.2-MIT.txt` and `docs/licenses/whisper.cpp-1.9.4-MIT.txt`. The small integration admits or drops the complete utterance based on detected speech; admitted audio is decoded whole so the gate cannot cut out short words. A missing detector or invalid result blocks transcript delivery rather than reverting to unfiltered recognition.

The owner's installed Base recognition weights use the whisper.cpp project's official `ggerganov/whisper.cpp` model source, revision `5359861c739e955e79d9a303bcbc70fb988958b1`, file `ggml-base.bin` (147951465 bytes), SHA-256 `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`. The original OpenAI Whisper weights are MIT licensed; the complete license is in `docs/licenses/openai-whisper-MIT.txt`. These local runtime weights are ignored data, not committed or redistributed. No model inference or owner audio is sent to the download source.

## MCP streaming parser

HTTP MCP tool responses use [eventsource-parser](https://github.com/rexxars/eventsource-parser), pinned at3.1.1, under MIT. The official MCP TypeScript SDK uses this same component for its Streamable HTTP client. HexiGrid reuses its SSE framing; custom code only handles bounded UTF8 input, exact JSON-RPC response selection and owned-response cleanup. The complete upstream MIT license is retained in `docs/licenses/eventsource-parser-3.1.1-MIT.txt` and the installed npm package. Official SDK1.32.0 (MIT) is used only by ignored acceptance fixtures, not bundled as a production dependency.

## Local release preparation tools

Local release preparation calls the separately installed npm CLI (`npm pack` and optionally `npm ci`), inspected version 11.4.2, and the Windows OS tar implementation, inspected bsdtar/libarchive 3.8.8. npm is distributed under the Artistic License 2.0; libarchive uses BSD licenses retained in its upstream source and installed distribution. No tool binary or source is bundled by this integration. Reuse these working pack/extraction tools instead of a custom archive parser. Only archives produced from owner-reviewed local source by this invocation are accepted. Node.js v24.14.0 supplies the existing process/filesystem integration. See docs/LOCAL-RELEASES.md for data boundaries and limitations.

## Codex LB integration

HexiGrid's optional local pool adapter uses the separately installed [Soju06/codex-lb](https://github.com/Soju06/codex-lb) HTTP APIs. Inspected version: 1.25.0-beta.9, commit f8ffbac2099a113fba54dfd8d77774f5bca80ffa; upstream license: MIT. No upstream source, executable or account credentials are redistributed by this adapter. Reuse its account authentication, quota collection and routing rather than rebuilding them. See docs/MODEL-POOL-INTEGRATION.md for the decision and boundaries. Any future bundling must retain upstream MIT attribution and license.

## Linked room fingerprints

Linked rooms use [@noble/hashes](https://github.com/paulmillr/noble-hashes) 1.8.0 (MIT) to produce the same SHA-256 reply and handoff fingerprints on desktop and Android. Its MIT notice is included in the Android room module bundle.

## Android Tailnet tunnel

The Android app embeds [TailSocks](https://github.com/bropines/tailsocks) 6.1.0, pinned to upstream commit `36c7545dc10d3c750503408f3ebb3b1c560941ad`, under BSD 3-Clause. The complete upstream license is packaged at `assets/licenses/TailSocks-LICENSE.txt` in the Android APK and retained at `mobile-android/android/app/src/main/assets/licenses/TailSocks-LICENSE.txt` in source. The integration uses TailSocks' Appctr AAR and its arm64 Tailscale userspace engine; it does not bundle a tailnet login or credentials. The local source checkout adds only Windows NDK host selection to `appctr/build.sh`; the upstream application code is unchanged. A clean independent rebuild with matching artifact hashes remains unverified.

## Windows incoming-call notifications

HexiGrid uses [node-notifier](https://github.com/mikaelbr/node-notifier) 10.0.1 (MIT) to present incoming-call toasts and action buttons through Windows. Its bundled [KDE SnoreToast](https://github.com/KDE/snoretoast) binary is version 0.7.0 (LGPL-3.0); the Start Menu registration uses that exact binary's toast-activator identity so Accept and Decline can be returned to the running local engine. Reusing the upstream toast transport avoids a custom Windows notification executable. The existing call handler still revalidates the active Link, session grants, policy, and call ID before either action changes state. Complete license texts are retained in `docs/licenses/node-notifier-10.0.1-MIT.txt` and `docs/licenses/snoretoast-0.7.0-LGPL-3.txt`. Setup, OS notification limitations and browser fallback are documented in `docs/WINDOWS-CALL-NOTIFICATIONS.md`.

## HexiKeys desktop addon

The embedded HexiKeys vault runs in the local HexiGrid engine using Node.js `node:crypto`. The Windows package uses the bundled Node.js runtime and its OpenSSL implementation. The Node.js license collection, including its OpenSSL notice, ships at `resources/runtime/LICENSE`.

The package also carries source from the owner's standalone HexiKeys task, its build recipe and the associated third-party notices under `integrations/hexikeys/notices/`. See [HexiKeys provenance](integrations/hexikeys/PROVENANCE.md) for source hashes and the standalone dependency inventory. The historical PyInstaller executable and its Python/Tk runtime are outside the HexiGrid package. Redistribution review of that standalone executable is required if it is ever included in a distribution.

HexiGrid includes a browser bundle of [WebLLM](https://github.com/mlc-ai/web-llm), version 0.2.85, under the Apache License 2.0. The bundled runtime is used only when a user chooses an on-device browser model. Model weights and WebAssembly libraries are downloaded directly by WebLLM from the model sources declared by its bundled registry and are cached by the user's browser.

The complete WebLLM license text ships with the browser bundle at `public/vendor/web-llm-LICENSE.txt`. HexiGrid's source remains under the license in [LICENSE.md](LICENSE.md).

HexiGrid also includes a locally built, lazy-loaded browser bundle of [Google model-viewer](https://github.com/google/model-viewer), version 4.3.1, and Three.js 0.183.0. Both are used only when an owner adds a GLB 3D agent avatar. Their complete license files ship at `public/vendor/LICENSE-APACHE-2.0.txt` and `public/vendor/three-LICENSE.txt`.

The 3D avatar viewer also includes a separate lazy-loaded bundle of [Pixiv three-vrm](https://github.com/pixiv/three-vrm), pinned at 3.5.5, for self-contained VRM 0.x/1.0 avatars. It reuses the existing Three.js 0.183.0 installation (the upstream peer range is `three >=0.137`) and is available under MIT. The bundle is requested only for a VRM profile; the generic GLB path remains model-viewer. Complete MIT license texts for three-vrm and its bundled Pixiv subpackages are retained in `public/vendor/licenses/`.

The avatar bundle also ships the Draco glTF decoder and Basis Universal texture transcoder from the pinned Three.js package. Both use Apache License 2.0. Compressed avatars load these local JavaScript/WebAssembly assets on demand, without a decoder CDN request. Meshopt decoding is already included in the model-viewer bundle.

The local Basis worker combines that transcoder with the pinned Three.js KTX2Loader worker (MIT). Its response policy permits the vendor's generated JavaScript bindings only inside this fixed worker, with network and child workers disabled. The owner document does not permit JavaScript eval. Small public Three.js ETC1S/UASTC test textures and their MIT license/provenance are under `test/fixtures/ktx2/`.

HexiGrid can install and run [Snowflake Arctic Embed S](https://huggingface.co/Snowflake/snowflake-arctic-embed-s) at the pinned revision recorded in `config/local-embedding-model.json`. The model is licensed under Apache-2.0 and is used for local retrieval embeddings. The installer verifies each artifact by SHA-256, retains the upstream model card beside the weights, and never checks for updates automatically. Inference uses the pinned `@huggingface/transformers` Node package, also licensed under Apache-2.0, with remote model loading disabled.
# Local animated call portraits

Optional portrait preparation adapts [KlingAIResearch/LivePortrait](https://github.com/KlingAIResearch/LivePortrait), MIT, at commit `9b294b3d0536135442ea73cb01e6cb3ca7029dd3`. Copyright 2024 Kuaishou Visual Generation and Interaction Center. Official MIT human checkpoints are pinned to KlingTeam/LivePortrait revision `82a4fa6735ca58432b6ce39301b4b9ee066dea47`, with six SHA-256 hashes in `integrations/liveportrait/source-manifest.json`. The runtime retains upstream LICENSE; source/weights are downloaded into ignored local data rather than redistributed in HexiGrid. OpenCV 4.10.0.84 is Apache-2.0; its bundled Haar cascade retains Intel's notice. PyTorch 2.8.0 has its upstream BSD-style notices. This integration excludes InsightFace and its research-only pretrained detectors. See `integrations/liveportrait/README.md` for setup, dependencies and amplitude-driven portrait limitations.
## Workspace document text extraction

The local Workspace retrieval path uses [Mozilla PDF.js](https://github.com/mozilla/pdf.js/) 6.5.438 (Apache-2.0) for PDF text extraction, [Mammoth](https://github.com/mwilliamson/mammoth.js) 1.13.0 (BSD-2-Clause) for DOCX raw text, [JSZip](https://github.com/Stuk/jszip) 3.10.2 under its MIT option to inspect bounded Office archives, and [@xmldom/xmldom](https://github.com/xmldom/xmldom) 0.8.15 (MIT) to parse selected OOXML parts from PPTX and XLSX files. Complete upstream license texts are retained in `docs/licenses/pdfjs-dist-6.5.438-Apache-2.0.txt`, `docs/licenses/mammoth-1.13.0-BSD-2-Clause.txt`, `docs/licenses/jszip-3.10.2-MIT.txt`, and `docs/licenses/xmldom-0.8.15-MIT.txt`. This local-only integration returns bounded plain text; it does not render document HTML, run formulas, follow external relationships, perform OCR, store a persistent document index, or make network requests. PPTX images and charts are not interpreted, and spreadsheet dates may remain numeric.

# Windows desktop packaging

The Windows desktop distribution uses [Electron](https://github.com/electron/electron) 44.9.1 (MIT), with its bundled Chromium notices; [Node.js](https://github.com/nodejs/node) 24.14.0 (MIT and bundled third-party notices); and a self-contained [Microsoft .NET runtime](https://github.com/dotnet/runtime) 9.0 (MIT and third-party notices; exact patch recorded in the build report) for the optional browser-call companion. Their license files are retained in the desktop distribution. [electron-builder](https://github.com/electron-userland/electron-builder) 26.15.3 (MIT) is a build tool. These do not change the HexiGrid license or grant rights to user-supplied content.

## HexOS virtualization on Windows

HexiGrid launches QEMU x86-64 and qemu-img as separate processes. The portable Windows QA build uses QEMU 11.1.4 from the signed upstream release, with a separately built 4 MiB x64 OVMF image from EDK II stable202611 and OpenSSL 3.5.10. Its package carries the source inventory at `resources/qemu/notices/SOURCES.md`, the exact eight DLL recipes and checksums in `resources/qemu/notices/msys2-sources.json`, and the accompanying license texts. [QEMU source releases](https://www.qemu.org/download/) · [EDK II source release](https://github.com/tianocore/edk2/releases/tag/edk2-stable202611)

Earlier retained Windows QA builds used QEMU 11.1.0, revision `v11.1.0-12130-ge470268ff4`. The binaries match the then-installed Windows distribution. The 64 audited firmware images and `share/edk2-licenses.txt` match the QEMU `v11.1.0` firmware tree, with the EDK II images compared after decompression. A local copy of the publisher’s fork contains the exact revision. Comparison against the August installer archive and verification of the legacy build’s source dependencies remain open. [Publisher source revision](https://repo.or.cz/qemu/ar7.git/commit/e470268ff446ec56728215a987ed166d5ed8fb64) · [Firmware inventory](https://github.com/qemu/qemu/blob/v11.1.0/pc-bios/README) · [Publisher archive checksum](https://qemu.weilnetz.de/w64/2026/qemu-w64-setup-20260811.sha512)

The earlier builds’ `libcrypto-3-x64.dll` and `libssl-3-x64.dll` match the MSYS2 `mingw-w64-x86_64-openssl` 3.6.3-1 archive. The packager can include the matching Apache 2.0 license at `resources/qemu/OPENSSL-LICENSE.txt` for that legacy DLL set. [MSYS2 binary archive](https://repo.msys2.org/mingw/mingw64/mingw-w64-x86_64-openssl-3.6.3-1-any.pkg.tar.zst) · [MSYS2 build source archive](https://repo.msys2.org/mingw/sources/mingw-w64-openssl-3.6.3-1.src.tar.zst)

HexiGrid embeds [noVNC](https://github.com/novnc/noVNC) 1.7.0 (MPL-2.0) from the pinned npm dependency `@novnc/novnc`. Its RFB viewer is served from that installed package and reaches QEMU’s loopback-only VNC WebSocket through the signed-in HexiGrid session. The upstream `LICENSE.txt` is retained with the package.
