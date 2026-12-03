# Third-party notices

Made by `node scripts/third-party-notices.ts` from `package-lock.json` and `src/core/models/catalog.ts`;
`tests/unit/scripts/notices.test.ts` fails when it is out of date. Each licence is the one the package
declares in its own `package.json`, as npm recorded it in the lock. "to verify" means the lock does
not give it (for a package), or no file in this repository states it (for a model and for Electron's own
parts).

## Speech models

Not part of the repository or the app: the app downloads them on first use from the sherpa-onnx releases on
GitHub (the addresses and digests are in `src/core/models/catalog.ts`) and keeps them on the computer.

| Model | File | Licence |
|---|---|---|
| parakeet-v3 | sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8.tar.bz2 | CC BY 4.0 (Parakeet Ultra by Moondream, a fine-tune of NVIDIA Parakeet TDT 0.6b v3) |
| whisper-turbo | sherpa-onnx-whisper-turbo.tar.bz2 | MIT (Whisper large-v3-turbo by OpenAI; huggingface.co/openai/whisper-large-v3-turbo) |
| vad | silero_vad.onnx | MIT (Silero VAD by the Silero Team; the LICENSE file of github.com/snakers4/silero-vad) |
| segmentation | sherpa-onnx-pyannote-segmentation-3-0.tar.bz2 | MIT (pyannote segmentation 3.0 by pyannote; huggingface.co/pyannote/segmentation-3.0, where the original asks for a sign-in) |
| embedding | 3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx | Apache-2.0 (CAM++ of the 3D-Speaker project; the licence of github.com/modelscope/3D-Speaker, the model's own card was not read) |

## Data in the source

| File | What | Licence |
|---|---|---|
| src/core/calendar/windowsZones.ts | Windows zone names from windowsZones.xml of Unicode CLDR 48 | Unicode License (as the file says) |
| src/core/meetingFile/lookAlike.ts | Characters that look alike, from confusables.txt of Unicode 18.0.0 (UTS #39) | Unicode License v3 (as the file says; unicode.org/license.txt) |

## Packages in the app

The production dependencies and everything they pull in, the Electron runtime, and React with React DOM and
scheduler, which the build puts into the windows' code. Electron carries the licences of Chromium, Node and
the other parts inside it in its own files: to verify in the built app.

| Package | Version | Licence |
|---|---|---|
| @anthropic-ai/sdk | 1.8.0 | Apache-2.0 |
| @azure/msal-common | 16.16.1 | MIT |
| @azure/msal-node | 7.2.1 | MIT |
| @babel/runtime | 7.29.13 | MIT |
| @modelcontextprotocol/core | 2.4.0 | Apache-2.0 |
| @modelcontextprotocol/server | 2.4.0 | Apache-2.0 |
| @openpgp/unbzip2-stream | 2.1.0 | MIT |
| @opentelemetry/api | 1.10.0 | Apache-2.0 |
| @stablelib/base64 | 1.0.1 | MIT |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause |
| commonmark | 0.31.2 | BSD-2-Clause |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 |
| electron | 45.5.0 | MIT |
| entities | 3.0.1 | BSD-2-Clause |
| fast-sha256 | 1.3.0 | Unlicense |
| json-schema-to-ts | 3.1.1 | MIT |
| jsonwebtoken | 9.0.3 | MIT |
| jwa | 2.0.1 | MIT |
| jws | 4.0.1 | MIT |
| lodash.includes | 4.3.0 | MIT |
| lodash.isboolean | 3.0.3 | MIT |
| lodash.isinteger | 4.0.4 | MIT |
| lodash.isnumber | 3.0.3 | MIT |
| lodash.isplainobject | 4.0.6 | MIT |
| lodash.isstring | 4.0.1 | MIT |
| lodash.once | 4.1.1 | MIT |
| mdurl | 1.0.1 | MIT |
| minimist | 1.2.8 | MIT |
| minisearch | 7.2.0 | MIT |
| ms | 2.1.3 | MIT |
| node-ical | 0.27.7 | Apache-2.0 |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| rrule-temporal | 2.2.9 | MIT |
| safe-buffer | 5.1.2 | MIT |
| scheduler | 0.28.0 | MIT |
| semver | 7.8.6 | ISC |
| sherpa-onnx-darwin-arm64 | 2.0.3 | Apache-2.0 |
| sherpa-onnx-darwin-x64 | 2.0.3 | Apache-2.0 |
| sherpa-onnx-linux-arm64 | 2.0.3 | Apache-2.0 |
| sherpa-onnx-linux-x64 | 2.0.3 | Apache-2.0 |
| sherpa-onnx-node | 2.0.3 | Apache-2.0 |
| sherpa-onnx-win-arm64 | 2.0.3 | Apache-2.0 |
| sherpa-onnx-win-ia32 | 2.0.3 | Apache-2.0 |
| sherpa-onnx-win-x64 | 2.0.3 | Apache-2.0 |
| standardwebhooks | 1.1.1 | MIT |
| temporal-polyfill | 1.0.8 | MIT |
| temporal-spec | 1.0.1 | Apache-2.0 |
| temporal-utils | 1.0.4 | MIT |
| ts-algebra | 2.0.0 | MIT |
| yaml | 2.9.1 | ISC |
| zod | 4.6.7 | MIT |

## Packages used to build and test only

Not in the app.

| Package | Version | Licence |
|---|---|---|
| @babel/code-frame | 7.29.7 | MIT |
| @babel/compat-data | 7.29.7 | MIT |
| @babel/core | 7.29.13 | MIT |
| @babel/generator | 7.29.15 | MIT |
| @babel/helper-compilation-targets | 7.29.13 | MIT |
| @babel/helper-globals | 7.29.7 | MIT |
| @babel/helper-module-imports | 7.29.7 | MIT |
| @babel/helper-module-transforms | 7.29.14 | MIT |
| @babel/helper-plugin-utils | 7.29.7 | MIT |
| @babel/helper-string-parser | 7.29.15 | MIT |
| @babel/helper-validator-identifier | 7.29.7 | MIT |
| @babel/helper-validator-option | 7.29.7 | MIT |
| @babel/helpers | 7.29.15 | MIT |
| @babel/parser | 7.29.15 | MIT |
| @babel/plugin-transform-arrow-functions | 7.29.7 | MIT |
| @babel/template | 7.29.7 | MIT |
| @babel/traverse | 7.29.15 | MIT |
| @babel/types | 7.29.15 | MIT |
| @biomejs/biome | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-android-arm64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-android-x64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-darwin-arm64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-darwin-x64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-linux-arm64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-linux-arm64-musl | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-linux-x64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-linux-x64-musl | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-win32-arm64 | 2.6.9 | MIT OR Apache-2.0 |
| @biomejs/cli-win32-x64 | 2.6.9 | MIT OR Apache-2.0 |
| @electron-internal/extract-zip | 1.0.8 | MIT |
| @electron/asar | 3.4.1 | MIT |
| @electron/fuses | 1.8.0 | MIT |
| @electron/get | 3.1.0 | MIT |
| @electron/get | 5.1.0 | MIT |
| @electron/notarize | 2.5.0 | MIT |
| @electron/osx-sign | 1.3.3 | BSD-2-Clause |
| @electron/rebuild | 4.2.1 | MIT |
| @electron/universal | 2.0.3 | MIT |
| @electron/windows-sign | 1.2.2 | BSD-2-Clause |
| @emnapi/core | 2.0.0-beta.2 | MIT |
| @emnapi/runtime | 2.0.0-beta.2 | MIT |
| @emnapi/wasi-threads | 2.2.0 | MIT |
| @isaacs/fs-minipass | 4.0.1 | ISC |
| @jridgewell/gen-mapping | 0.3.13 | MIT |
| @jridgewell/remapping | 2.3.5 | MIT |
| @jridgewell/resolve-uri | 3.1.3 | MIT |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT |
| @jridgewell/trace-mapping | 0.3.31 | MIT |
| @malept/cross-spawn-promise | 2.0.0 | Apache-2.0 |
| @malept/flatpak-bundler | 0.4.0 | MIT |
| @napi-rs/wasm-runtime | 1.2.6 | MIT |
| @noble/hashes | 1.8.0 | MIT |
| @oxc-project/types | 0.156.0 | MIT |
| @peculiar/asn1-schema | 2.11.1 | MIT |
| @peculiar/json-schema | 1.1.12 | MIT |
| @peculiar/utils | 2.0.3 | MIT |
| @peculiar/webcrypto | 1.7.2 | MIT |
| @playwright/test | 1.65.1 | Apache-2.0 |
| @rolldown/binding-android-arm-eabi | 1.2.19 | MIT |
| @rolldown/binding-android-arm64 | 1.2.19 | MIT |
| @rolldown/binding-darwin-arm64 | 1.2.19 | MIT |
| @rolldown/binding-darwin-x64 | 1.2.19 | MIT |
| @rolldown/binding-freebsd-x64 | 1.2.19 | MIT |
| @rolldown/binding-linux-arm-gnueabihf | 1.2.19 | MIT |
| @rolldown/binding-linux-arm64-gnu | 1.2.19 | MIT |
| @rolldown/binding-linux-arm64-musl | 1.2.19 | MIT |
| @rolldown/binding-linux-ppc64-gnu | 1.2.19 | MIT |
| @rolldown/binding-linux-s390x-gnu | 1.2.19 | MIT |
| @rolldown/binding-linux-x64-gnu | 1.2.19 | MIT |
| @rolldown/binding-linux-x64-musl | 1.2.19 | MIT |
| @rolldown/binding-openharmony-arm64 | 1.2.19 | MIT |
| @rolldown/binding-wasm32-wasi | 1.2.19 | MIT |
| @rolldown/binding-win32-arm64-msvc | 1.2.19 | MIT |
| @rolldown/binding-win32-x64-msvc | 1.2.19 | MIT |
| @rolldown/pluginutils | 1.1.1 | MIT |
| @sindresorhus/is | 4.6.0 | MIT |
| @szmarczak/http-timer | 4.0.6 | MIT |
| @tybys/wasm-util | 0.10.5 | MIT |
| @types/cacheable-request | 6.0.3 | MIT |
| @types/chai | 5.2.3 | MIT |
| @types/debug | 4.1.13 | MIT |
| @types/deep-eql | 4.0.2 | MIT |
| @types/estree | 1.0.11 | MIT |
| @types/fs-extra | 9.0.13 | MIT |
| @types/http-cache-semantics | 4.2.0 | MIT |
| @types/keyv | 3.1.4 | MIT |
| @types/ms | 2.1.0 | MIT |
| @types/node | 24.19.2 | MIT |
| @types/node | 26.6.11 | MIT |
| @types/react | 19.3.3 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @types/responselike | 1.0.3 | MIT |
| @typescript/typescript-aix-ppc64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-darwin-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-darwin-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-freebsd-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-freebsd-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-arm | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-loong64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-mips64el | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-ppc64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-riscv64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-s390x | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-netbsd-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-netbsd-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-openbsd-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-openbsd-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-sunos-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-win32-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-win32-x64 | 7.0.2 | Apache-2.0 |
| @vitejs/plugin-react | 6.3.0 | MIT |
| @vitest/mocker | 5.1.2 | MIT |
| @vitest/spy | 5.1.2 | MIT |
| @xmldom/xmldom | 0.8.15 | MIT |
| abbrev | 4.0.0 | ISC |
| agent-base | 7.1.4 | MIT |
| ajv | 8.20.0 | MIT |
| ansi-regex | 5.0.1 | MIT |
| ansi-styles | 4.3.0 | MIT |
| app-builder-lib | 26.18.0 | MIT |
| argparse | 2.0.1 | Python-2.0 |
| asn1js | 3.1.0 | BSD-3-Clause |
| assertion-error | 2.0.1 | MIT |
| async | 3.2.6 | MIT |
| async-exit-hook | 2.0.1 | MIT |
| asynckit | 0.4.0 | MIT |
| at-least-node | 1.0.0 | ISC |
| aws4 | 1.13.2 | MIT |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 4.0.4 | MIT |
| base64-js | 1.5.1 | MIT |
| baseline-browser-mapping | 2.11.39 | Apache-2.0 |
| bluebird | 3.7.2 | MIT |
| boolean | 3.2.0 | MIT |
| brace-expansion | 1.1.22 | MIT |
| brace-expansion | 2.1.8 | MIT |
| brace-expansion | 5.1.0 | MIT |
| browserslist | 4.29.6 | MIT |
| buffer-from | 1.1.2 | MIT |
| builder-util | 26.16.0 | MIT |
| builder-util-runtime | 9.7.0 | MIT |
| bytestreamjs | 2.0.1 | BSD-3-Clause |
| cac | 7.1.1 | MIT |
| cacheable-lookup | 5.0.4 | MIT |
| cacheable-request | 7.0.4 | MIT |
| call-bind-apply-helpers | 1.0.2 | MIT |
| caniuse-lite | 1.0.30001828 | CC-BY-4.0 |
| chai | 6.3.0 | MIT |
| chalk | 4.1.2 | MIT |
| chownr | 3.0.0 | BlueOak-1.0.0 |
| chromium-pickle-js | 0.2.0 | MIT |
| ci-info | 4.3.1 | MIT |
| ci-info | 4.5.0 | MIT |
| cliui | 8.0.1 | ISC |
| clone-response | 1.0.3 | MIT |
| color-convert | 2.0.1 | MIT |
| color-name | 1.1.4 | MIT |
| combined-stream | 1.0.8 | MIT |
| commander | 5.1.0 | MIT |
| commander | 9.5.0 | MIT |
| compare-version | 0.1.2 | MIT |
| concat-map | 0.0.1 | MIT |
| convert-source-map | 2.0.0 | MIT |
| core-util-is | 1.0.3 | MIT |
| cross-dirname | 0.1.0 | MIT |
| cross-spawn | 7.1.2 | MIT |
| csstype | 3.2.4 | MIT |
| debug | 4.4.3 | MIT |
| decompress-response | 6.0.0 | MIT |
| defer-to-connect | 2.0.1 | MIT |
| define-data-property | 1.1.4 | MIT |
| define-properties | 1.2.1 | MIT |
| delayed-stream | 1.0.0 | MIT |
| detect-libc | 2.1.2 | Apache-2.0 |
| detect-node | 2.1.0 | MIT |
| dir-compare | 4.2.0 | MIT |
| dmg-builder | 26.18.0 | MIT |
| dotenv | 16.6.1 | BSD-2-Clause |
| dotenv-expand | 11.0.7 | BSD-2-Clause |
| dunder-proto | 1.0.1 | MIT |
| duplexer2 | 0.1.4 | BSD-3-Clause |
| ejs | 3.1.10 | Apache-2.0 |
| electron-builder | 26.18.0 | MIT |
| electron-builder-squirrel-windows | 26.18.0 | MIT |
| electron-publish | 26.18.0 | MIT |
| electron-to-chromium | 1.5.493 | ISC |
| electron-vite | 6.0.0 | MIT |
| electron-winstaller | 5.4.0 | MIT |
| emoji-regex | 8.0.0 | MIT |
| end-of-stream | 1.4.5 | MIT |
| env-paths | 2.2.1 | MIT |
| env-paths | 3.0.0 | MIT |
| err-code | 2.0.3 | MIT |
| es-define-property | 1.0.1 | MIT |
| es-errors | 1.3.0 | MIT |
| es-module-lexer | 2.3.2 | MIT |
| es-object-atoms | 1.1.2 | MIT |
| es-set-tostringtag | 2.1.0 | MIT |
| es6-error | 4.1.1 | MIT |
| escalade | 3.2.0 | MIT |
| escape-string-regexp | 4.0.0 | MIT |
| estree-walker | 3.0.3 | MIT |
| expect-type | 1.4.0 | Apache-2.0 |
| exponential-backoff | 3.1.3 | Apache-2.0 |
| fast-deep-equal | 3.1.3 | MIT |
| fast-uri | 3.1.9 | BSD-3-Clause |
| fdir | 6.5.0 | MIT |
| filelist | 1.0.6 | Apache-2.0 |
| form-data | 4.0.6 | MIT |
| fs-extra | 10.1.0 | MIT |
| fs-extra | 11.3.1 | MIT |
| fs-extra | 11.4.1 | MIT |
| fs-extra | 7.0.1 | MIT |
| fs-extra | 8.1.0 | MIT |
| fs-extra | 9.1.0 | MIT |
| fs.realpath | 1.0.0 | ISC |
| fsevents | 2.3.3 | MIT |
| function-bind | 1.1.2 | MIT |
| gensync | 1.0.0-beta.2 | MIT |
| get-caller-file | 2.0.5 | ISC |
| get-intrinsic | 1.3.0 | MIT |
| get-proto | 1.0.1 | MIT |
| get-stream | 5.2.0 | MIT |
| glob | 7.2.3 | ISC |
| global-agent | 3.0.0 | BSD-3-Clause |
| globalthis | 1.0.4 | MIT |
| gopd | 1.2.0 | MIT |
| got | 11.8.6 | MIT |
| graceful-fs | 4.2.12 | BlueOak-1.0.0 |
| has-flag | 4.0.0 | MIT |
| has-property-descriptors | 1.0.2 | MIT |
| has-symbols | 1.1.0 | MIT |
| has-tostringtag | 1.0.2 | MIT |
| hasown | 2.0.4 | MIT |
| hosted-git-info | 4.1.0 | ISC |
| http-cache-semantics | 4.3.0 | BSD-2-Clause |
| http-proxy-agent | 7.0.2 | MIT |
| http2-wrapper | 1.0.3 | MIT |
| https-proxy-agent | 7.0.6 | MIT |
| inflight | 1.0.6 | ISC |
| inherits | 2.0.4 | ISC |
| is-fullwidth-code-point | 3.0.0 | MIT |
| isarray | 1.0.0 | MIT |
| isbinaryfile | 4.0.10 | MIT |
| isbinaryfile | 5.0.7 | MIT |
| isexe | 2.0.0 | ISC |
| isexe | 3.1.5 | BlueOak-1.0.0 |
| isexe | 4.0.0 | BlueOak-1.0.0 |
| jake | 10.9.4 | Apache-2.0 |
| jiti | 2.7.0 | MIT |
| js-tokens | 4.0.0 | MIT |
| js-yaml | 4.3.2 | MIT |
| jsesc | 3.1.0 | MIT |
| json-buffer | 3.0.1 | MIT |
| json-schema-traverse | 1.0.0 | MIT |
| json-stringify-safe | 5.0.1 | ISC |
| json5 | 2.2.3 | MIT |
| jsonfile | 4.0.0 | MIT |
| jsonfile | 6.2.1 | MIT |
| keyv | 4.5.4 | MIT |
| lazy-val | 1.0.5 | MIT |
| lightningcss | 1.33.0 | MPL-2.0 |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 |
| lightningcss-linux-x64-musl | 1.33.0 | MPL-2.0 |
| lightningcss-win32-arm64-msvc | 1.33.0 | MPL-2.0 |
| lightningcss-win32-x64-msvc | 1.33.0 | MPL-2.0 |
| lodash | 4.18.1 | MIT |
| lowercase-keys | 2.0.0 | MIT |
| lru-cache | 5.1.1 | ISC |
| lru-cache | 6.0.0 | ISC |
| magic-string | 1.4.5 | MIT |
| matcher | 3.0.0 | MIT |
| math-intrinsics | 1.1.0 | MIT |
| mime | 2.6.0 | MIT |
| mime-db | 1.52.0 | MIT |
| mime-types | 2.1.35 | MIT |
| mimic-response | 1.0.1 | MIT |
| mimic-response | 3.1.0 | MIT |
| minimatch | 10.2.6 | BlueOak-1.0.0 |
| minimatch | 3.1.5 | ISC |
| minimatch | 5.1.9 | ISC |
| minimatch | 9.0.9 | ISC |
| minipass | 7.1.3 | BlueOak-1.0.0 |
| minizlib | 3.1.0 | MIT |
| mkdirp | 0.5.6 | MIT |
| nanoid | 3.3.20 | MIT |
| node-abi | 4.43.0 | MIT |
| node-api-version | 0.2.1 | MIT |
| node-gyp | 12.4.0 | MIT |
| node-int64 | 0.4.0 | MIT |
| node-releases | 2.0.65 | MIT |
| nopt | 9.0.0 | ISC |
| normalize-url | 6.1.0 | MIT |
| object-keys | 1.1.1 | MIT |
| obug | 3.0.0 | MIT |
| once | 1.4.0 | ISC |
| p-cancelable | 2.1.1 | MIT |
| p-limit | 3.1.0 | MIT |
| path-is-absolute | 1.0.1 | MIT |
| path-key | 3.1.1 | MIT |
| pe-library | 0.4.1 | MIT |
| picocolors | 1.1.1 | ISC |
| picomatch | 4.0.7 | MIT |
| pkijs | 3.4.3 | BSD-3-Clause |
| playwright | 1.65.1 | Apache-2.0 |
| playwright-core | 1.65.1 | Apache-2.0 |
| plist | 3.1.0 | MIT |
| postcss | 8.5.33 | MIT |
| postject | 1.0.0-alpha.6 | MIT |
| proc-log | 6.1.0 | ISC |
| process-nextick-args | 2.0.1 | MIT |
| progress | 2.0.3 | MIT |
| promise-retry | 2.0.1 | MIT |
| proper-lockfile | 4.1.2 | MIT |
| pump | 3.0.4 | MIT |
| pvtsutils | 1.3.6 | MIT |
| pvutils | 1.2.0 | MIT |
| quick-lru | 5.1.1 | MIT |
| read-binary-file-arch | 1.0.6 | MIT |
| readable-stream | 2.3.8 | MIT |
| require-directory | 2.1.1 | MIT |
| require-from-string | 2.0.2 | MIT |
| resedit | 1.7.2 | MIT |
| resolve-alpn | 1.2.1 | MIT |
| responselike | 2.0.1 | MIT |
| retry | 0.12.0 | MIT |
| rimraf | 2.6.3 | ISC |
| roarr | 2.15.4 | BSD-3-Clause |
| rolldown | 1.2.19 | MIT |
| sanitize-filename | 1.6.5 | WTFPL OR ISC |
| sax | 1.6.1 | BlueOak-1.0.0 |
| semver | 5.7.3 | ISC |
| semver | 6.3.2 | ISC |
| semver | 7.7.4 | ISC |
| semver-compare | 1.0.0 | MIT |
| serialize-error | 7.0.1 | MIT |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| signal-exit | 3.0.7 | ISC |
| simple-update-notifier | 2.0.0 | MIT |
| source-map | 0.6.1 | BSD-3-Clause |
| source-map-js | 1.2.4 | BSD-3-Clause |
| source-map-support | 0.5.21 | MIT |
| sprintf-js | 1.1.3 | BSD-3-Clause |
| stat-mode | 1.0.0 | MIT |
| std-env | 4.3.0 | MIT |
| string-width | 4.2.3 | MIT |
| string_decoder | 1.1.1 | MIT |
| strip-ansi | 6.0.1 | MIT |
| sumchecker | 3.0.1 | Apache-2.0 |
| supports-color | 7.2.0 | MIT |
| tar | 7.5.24 | BlueOak-1.0.0 |
| temp | 0.9.4 | MIT |
| temp-file | 3.4.0 | MIT |
| tiny-async-pool | 1.3.0 | MIT |
| tinybench | 6.2.5 | MIT |
| tinyexec | 1.3.1 | MIT |
| tinyglobby | 0.2.17 | MIT |
| tmp | 0.2.7 | MIT |
| tmp-promise | 3.0.3 | MIT |
| truncate-utf8-bytes | 1.0.2 | WTFPL |
| tslib | 2.9.1 | 0BSD |
| type-fest | 0.13.1 | (MIT OR CC0-1.0) |
| typescript | 7.0.2 | Apache-2.0 |
| undici | 6.29.1 | MIT |
| undici | 7.30.2 | MIT |
| undici-types | 7.24.6 | MIT |
| undici-types | 8.9.0 | MIT |
| universalify | 0.1.2 | MIT |
| universalify | 2.0.1 | MIT |
| unzipper | 0.12.5 | MIT |
| update-browserslist-db | 1.4.0 | MIT |
| utf8-byte-length | 1.0.5 | (WTFPL OR MIT) |
| util-deprecate | 1.0.2 | MIT |
| vite | 8.3.8 | MIT |
| vitest | 5.1.2 | MIT |
| webcrypto-core | 1.9.2 | MIT |
| which | 2.0.2 | ISC |
| which | 5.0.0 | ISC |
| which | 6.0.1 | ISC |
| why-is-node-running | 3.2.1 | MIT |
| wrap-ansi | 7.0.0 | MIT |
| wrappy | 1.0.2 | ISC |
| xmlbuilder | 15.1.1 | MIT |
| y18n | 5.0.8 | ISC |
| yallist | 3.1.1 | ISC |
| yallist | 4.0.0 | ISC |
| yallist | 5.0.0 | BlueOak-1.0.0 |
| yargs | 17.7.3 | MIT |
| yargs-parser | 21.1.1 | ISC |
| yocto-queue | 0.1.0 | MIT |

## Licences counted

- MIT: 309
- Apache-2.0: 48
- ISC: 37
- MPL-2.0: 12
- BSD-3-Clause: 11
- MIT OR Apache-2.0: 11
- BlueOak-1.0.0: 9
- BSD-2-Clause: 7
- (MIT OR CC0-1.0): 1
- (WTFPL OR MIT): 1
- 0BSD: 1
- CC-BY-4.0: 1
- Python-2.0: 1
- Unlicense: 1
- WTFPL: 1
- WTFPL OR ISC: 1
