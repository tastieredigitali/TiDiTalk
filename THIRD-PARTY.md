# Third-party components

Tiditalk is released under AGPL-3.0-or-later. It uses the following
third-party components, each under its own license.

## Runtime dependencies (installed by npm)

| Component | License |
|-----------|---------|
| [mediasoup](https://mediasoup.org) / mediasoup-client | ISC |
| [Socket.IO](https://socket.io) | MIT |
| [Express](https://expressjs.com) | MIT |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT |
| [Nodemailer](https://nodemailer.com) | MIT-0 |
| [bcryptjs](https://github.com/dcodeIO/bcrypt.js) | BSD-3-Clause |
| [dotenv](https://github.com/motdotla/dotenv) | BSD-2-Clause |
| [cors](https://github.com/expressjs/cors) | MIT |

`public/assets/js/mediasoup-client.min.js` is a bundle of mediasoup-client
(ISC), regenerated at every Docker build.

## Downloaded by the setup scripts (not stored in the repository)

| Component | License | Script |
|-----------|---------|--------|
| [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) (Face Landmarker: 3D head pose and 52 expressions, used by the 3D and, since 1.9.1, the classic 2D face effects; Image Segmenter with the selfie segmenter model, used by the virtual backgrounds since 1.9.0) | Apache-2.0 | `setup-mediapipe.sh` |
| [three.js](https://threejs.org) (3D rendering of the face effects) | MIT | `setup-mediapipe.sh` |
| [Twemoji](https://github.com/jdecked/twemoji) graphics used by face effects | CC-BY 4.0 — © Twitter, Inc and other contributors | `setup-effects.sh` |
| Background photos (56, with thumbnails) from [Unsplash](https://unsplash.com) | [Unsplash License](https://unsplash.com/license) — free to use, no attribution required | `setup-backgrounds.sh` |
| [RNNoise](https://gitlab.xiph.org/xiph/rnnoise) noise suppression, WebAssembly build from [@jitsi/rnnoise-wasm](https://github.com/jitsi/rnnoise-wasm) (`public/assets/vendor/rnnoise/`, license text alongside the file) | RNNoise: BSD-3-Clause — © Xiph.Org, Mozilla; wasm build: Apache-2.0 — © 8x8 / Jitsi | `setup-rnnoise.sh` |
| Emoji names and keywords for the reactions picker, from [emojibase-data](https://emojibase.dev) (`public/assets/vendor/emoji/`) | MIT | `setup-emoji.sh` |
| Fonts: [Bricolage Grotesque](https://fonts.google.com/specimen/Bricolage+Grotesque), [Instrument Sans](https://fonts.google.com/specimen/Instrument+Sans) (`public/assets/vendor/fonts/`) | SIL Open Font License 1.1 | `setup-fonts.sh` |
| MediaPipe models for the room since 1.10.0: Gesture Recognizer (`gesture_recognizer.task`, open palm to raise the hand) and BlazeFace full range face detector (`blaze_face_full_range.tflite`, auto framing) | Apache-2.0 — © Google LLC | `setup-mediapipe.sh` |
| Chat GIFs: [Noto Animated Emoji](https://googlefonts.github.io/noto-emoji-animation/) (Lottie JSON, `public/assets/vendor/gifs/`), played with [lottie-web](https://github.com/airbnb/lottie-web) (`lottie_light`) | Noto animated emoji: CC BY 4.0 — © Google LLC; lottie-web: MIT — © Airbnb | `setup-gifs.sh` |

## Bundled assets

| Asset | License |
|-------|---------|
| Reaction sounds (`public/assets/sounds`) | from [MiroTalk SFU](https://github.com/miroslavpejic85/mirotalksfu), AGPL-3.0 — © Miroslav Pejic |
| Canonical face mesh (`public/assets/effects3d/facemesh.json`: vertices, UVs and triangles of MediaPipe's `canonical_face_model.obj`) | Apache-2.0 — © Google LLC |
| 3D face effects (`public/assets/effects3d/{models,hair,chars,paints,premium,premium2,premium3,premium4,premium5,premium6}`: hats, glasses, wigs, beards, characters, animals, costumes, accessories, fun effects, face paints — procedural, written for Tiditalk) and their thumbnails | part of Tiditalk, AGPL-3.0 |
| Free 3D models in `public/assets/effects3d/glb/` | CC0 / CC-BY 4.0 / Apache-2.0 — authors and sources in [`public/assets/effects3d/glb/CREDITS.md`](public/assets/effects3d/glb/CREDITS.md) |
| Background placeholders (`public/assets/backgrounds/*.svg`) and illustrations (`public/assets/backgrounds/6*-*.png`: synthwave, pixel art) | part of Tiditalk, AGPL-3.0 |
