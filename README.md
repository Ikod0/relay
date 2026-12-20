# Relay — browser-only live speech translator (v0.1.0)

A static, microphone-to-speaker translation prototype for **English, French and Italian**. No audio, transcripts or voice embeddings are sent to an inference API. Model weights are downloaded on demand; the browser's Cache Storage holds them subject to device quota. Microphone and speaker state live in RAM and are discarded at the end of each run.

## Run or publish

Requires Node.js 20+ (22 recommended).

```sh
npm ci
npm test
npm run dev
# production
npm run build
npm run preview
```

[Open Relay](https://ikod0.github.io/relay/)

The microphone works over HTTPS or localhost. This repository uses GitHub Actions to test, build and deploy pushes to `main` to GitHub Pages. Vite uses a relative base so assets and workers load under `/relay/`.

No model weights are committed: several exceed GitHub's 100 MB ordinary file limit. Both inference runtimes, tokenization code and UI are bundled/served from the site itself. For first-use convenience, the default model fetch host is Hugging Face; inference is still entirely local. The **Advanced model hosting** field allows an owner-hosted static model mirror instead.

To strictly self-host weights as well:
1. `pip install huggingface_hub`
2. `python scripts/download-models.py --output models --fp16`
3. Serve the resulting directory from an HTTPS host supporting CORS, with layout `models/<organization>/<repository>/...`. Enter the HTTPS directory URL ending in `models/` in Relay's **Model mirror** field. Large assets should live on a suitable static/object-storage host, not GitHub Pages.

The mirror helper supports `--marian-only` and `--no-pocket` to save disk space. Keep model licenses and attribution with mirrored weights.

## Controls
- The lower-right build label shows the package version and GitHub Actions run number. Tap it three times within 1.5 seconds to toggle developer diagnostics in Settings. The choice stays on this device.
- In the home-screen app, use **Settings → Check access** to test microphone permission without loading models. Relay releases the test stream immediately.
- Use **Save on device** in Settings while online to prepare the current selection. The button changes with setup progress. **Request persistent storage** appears if storage protection is available but has not been granted. Browsers can refuse. Clearing site data removes saved files. Open and save a previously exported pack in the installed app if it uses separate storage. Verify the selected files in **Model files on this device** before going offline.
- Swipe/scroll either language wheel, or click a flag; use arrows on a focused wheel. Equal selections swap automatically.
- The swap symbol reverses the languages.
- Choose Whisper precision, translation model and precision, output voice and back end.
- **Match my voice** uses the first roughly three seconds of voiced microphone input, with permission, as Pocket TTS conditioning. Later clean phrases may refresh conditioning when expression is enabled. No reference is saved to disk.
- **Device voice** uses an installed, local-service browser speech synthesis voice only; it is not voice cloning. If unavailable, use Pocket TTS or captions only. No fallback to a remote voice is permitted.
- **Captions only** measures ASR and MT without TTS.
- Preload models if desired; the first load can take minutes. Tap the microphone to start; tap again to stop capturing and finish queued output, and again to cancel the remaining work. Headphones are strongly recommended.
- Translation comparison accepts an arbitrary text sentence using the selected translation engine; use the same sentence after switching model or precision.
- Export benchmark produces local JSON with stage measurements, not recorded audio or transcript.

## Model design
| Stage | Choice |
|---|---|
| Capture | AudioWorklet, mono PCM 20 ms frames, native echo cancellation |
| Segmentation | Adaptive energy gate with 200 ms pre-roll, normally 400 ms pause, maximum ~6 s. Only the recognition copy receives bounded gain. |
| ASR | Multilingual Whisper Tiny, Base (default) or Small, INT8/fp16, WebGPU or WASM |
| Translation | `Xenova/nllb-200-distilled-600M` (direct six directions), or `Xenova/opus-mt-{en-fr,fr-en,en-it,it-en}` |
| Marian FR ↔ IT | Two verified English-pivot models, explicitly indicated in UI |
| Voice | Pocket TTS, KevinAHM multilingual INT8 ONNX export; English (April 2026), Italian and French 24-layer language bundles |
| Style | Actual microphone reference conditioning; optional periodic reference updates and mild source-energy-based playback gain; pitch is analyzed for the benchmark, not imposed on target phonemes |
| Inference | Transformers.js 3.8.1 + ONNX Runtime Web. Pocket TTS 1.20 ONNX Runtime WASM; one independent worker |
| Playback | Stateful Pocket TTS incremental 24 kHz PCM, ordered Web Audio scheduling |
| Storage | browser cache only for weights and static shell; no persistent voice/audio/transcripts |

### Download estimates (decimal, weights only, excluding graph/runtime memory)
- Whisper Tiny, Base and Small use about 41, 77 and 249 MB respectively in INT8, or 76, 146 and 486 MB in FP16.
- NLLB: INT8 ~895 MB; FP16 ~1.76 GB, for the merged decoder and encoder. This exceeds the raw parameter-size estimate because exported graph weights are duplicated.
- Marian: ~100–110 MB INT8 per pair; two for FR/IT in either direction.
- Pocket TTS: ~146 MB English/Italian; ~375 MB French 24-layer. These language bundles are loaded only for the target direction.
- **Use lightweight models** selects Whisper Base and MarianMT in INT8 and keeps the selected voice. Default FR → EN needs roughly 333 MB of weights with voice matching or 187 MB with a local device voice. Smaller models may make more recognition errors. FP16 requires WebGPU and compatible hardware.
- Older installations without a saved Whisper choice start with Base. Select Small to reuse previous Whisper Small packs. Switching models leaves older files in storage. **Remove saved weights** clears known ONNX weights for all language pairs on the default host and current mirror after confirmation. It keeps preferences, runtime files, small configuration files and exported packs. To clear a previous mirror, enter its URL first.
- When all selected weights are saved, Relay begins preparing them on page open. Tapping the mic reuses that work. Runtime and configuration files may still need a network connection. Only a mic tap requests microphone access.
- **Model files on this device** lists known saved weights, the storage used for each and any missing files for the current selection. The progress percentage counts each weight and each model initialization as one step, with partial download credit when the file size is known. It does not estimate remaining time.
- Relay queues large transfers and retries transient failures twice. Auto uses WASM for INT8 recognition with INT8 MarianMT after an incorrect WebGPU translation in a desktop Chrome test. WebGPU remains selectable.

### Latency and limitations
This version implements asynchronous phrase streaming, not a simultaneous linguistically stable word-by-word decoder. Maximum-duration segmentation can cut words; no overlap correction, context-aware commitment, or wait-k policy yet. Pocket TTS streams generated audio chunks rather than waiting for the whole sentence. Initial speaker conditioning and model download are not part of steady state. Voice reference updates provide a useful expression experiment, not guaranteed reproduction of emotions or source prosody. The 1–3 s target is **not demonstrated**; a queue limit stops recording rather than silently dropping phrases if the device cannot keep up. Adaptive time stretching and end-to-end delay correction are future work. Browser native echo cancellation is imperfect. Test with headphones.

Device voice mode explicitly requires a local service voice, so some mobile devices may have no available voice. GitHub Pages lacks the required COOP/COEP headers for cross-origin isolation; WASM runs single-threaded in this case. A separate static HTTPS host supporting those headers can enable multi-threading. On Safari/iOS, GPU and memory limitations may require captions-only or Marian+device mode.

### Benchmarks
The export contains phrase-start to first scheduled audio (or captions, if selected), phrase-end to output, ASR/MT time, ASR+MT computation real-time factor, TTS total time, source pitch and energy. Web Audio scheduled latency is an estimate; physical speaker output delay is not hardware measured. Use the same prerecorded script in each direction and change one variable at a time (model, precision, synthesis). Assess transcription and translation accuracy manually, with latency, dropped/aborted runs and speaker similarity on the target device.

## Attribution and license
- Whisper ONNX [Tiny](https://huggingface.co/onnx-community/whisper-tiny), [Base](https://huggingface.co/onnx-community/whisper-base) and [Small](https://huggingface.co/onnx-community/whisper-small) use upstream Whisper (MIT).
- Marian models: https://huggingface.co/Xenova (check each underlying Helsinki-NLP model's license).
- NLLB: https://huggingface.co/Xenova/nllb-200-distilled-600M — CC BY-NC 4.0; intended for noncommercial testing.
- Pocket TTS: https://github.com/kyutai-labs/pocket-tts and https://huggingface.co/KevinAHM/pocket-tts-onnx (CC BY 4.0 ONNX weights). The worker and browser SentencePiece implementation were adapted from https://huggingface.co/spaces/KevinAHM/pocket-tts-web, Apache-2.0 code; see `public/vendor/CODE-LICENSE`. Changes include mounting the worker for another application, configurable model host, French bundle, cache-aware sequential initialization, speaker state cleanup, and local ONNX runtime.
- ONNX Runtime and Transformers.js are provided under their respective package licenses.

Only clone voices with informed permission. This prototype does not implement a synthetic-audio watermark or authentication of speaker identity.

## Verification
- `npm test` covers routing, quiet speech, gain limits, segmentation, prosody, model storage and browser behavior.
- `npm run build`: Vite production build succeeded with local runtime assets.
- Optional browser UI smoke test: install Python Playwright, then `python -m playwright install chromium`. Serve the production build on localhost:4173, and run `python tests/browser-smoke.py`. Set `CHROMIUM_PATH` if you have a separate Chromium binary. Mobile-sized UI test passed in a headless Chromium session.
- A real local single-thread WASM model test loaded INT8 Whisper small and FR→EN MarianMT, then translated “Bonjour, je voudrais aller à Rome demain matin.” into “Hello, I'd like to go to Rome tomorrow morning.” The measured MT execution was 712 ms on the test executor; actual device performance varies. Transformers.js warned that its Marian tokenizer approximation may reduce translation accuracy.
- Full local browser smoke test on synthetic microphone input (Flite, not a real person's recording): English → Italian, Whisper small INT8, MarianMT INT8, Pocket TTS INT8, WASM single-threaded. All model sessions initialized, original text appeared, target text appeared, the Pocket TTS worker emitted PCM, playback completed and the capture queue drained. The first phrase was recognized as “Hello, I would like to go to Rome tomorrow morning.”, and translated as “Hello, vorrei andare a Roma domani mattina.” (the greeting was incorrectly left in English). First audio was scheduled at 21.7 s from phrase start; ASR+MT RTF was 4.42×. **This test failed the latency target.** The current CPU path is not a real-time solution; WebGPU and subsequent streaming/compute optimizations are required. No claim is made about voice identity or expressive fidelity based on synthetic speech alone.
