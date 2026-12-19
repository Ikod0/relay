"""Mirror model artifacts on your own HTTPS static server.
Usage: pip install 'huggingface_hub>=0.26'; python scripts/download-models.py --output models
Use --fp16 to mirror both precisions. Models can be large; check disk and license first.
"""
from argparse import ArgumentParser
from pathlib import Path
from huggingface_hub import snapshot_download
p=ArgumentParser()
p.add_argument('--output',type=Path,default=Path('models'))
p.add_argument('--fp16',action='store_true')
p.add_argument('--marian-only',action='store_true')
p.add_argument('--no-pocket',action='store_true')
args=p.parse_args()
precision=['quantized']+(['fp16'] if args.fp16 else [])
models=['onnx-community/whisper-tiny','onnx-community/whisper-base','onnx-community/whisper-small','Xenova/opus-mt-en-fr','Xenova/opus-mt-fr-en','Xenova/opus-mt-en-it','Xenova/opus-mt-it-en']
if not args.marian_only: models.append('Xenova/nllb-200-distilled-600M')
for repo in models:
    patterns=['*.json','*.model','*.txt','*.spm','README.md','LICENSE*']
    for dtype in precision:
        patterns += [f'onnx/{name}_{dtype}.onnx*' for name in ['encoder_model','decoder_model_merged']]
    snapshot_download(repo_id=repo,local_dir=args.output/repo,allow_patterns=patterns)
if not args.no_pocket:
    repo='KevinAHM/pocket-tts-onnx'
    patterns=['README.md','LICENSE*']
    for lang in ['english_2026-04','italian','french_24l']:
        patterns += [f'onnx/{lang}/{name}' for name in ['bundle.json','tokenizer.model','bos_before_voice.npy','*_int8.onnx']]
    snapshot_download(repo_id=repo,revision='58a6d00cf13d239b6748cb0769f35c580a8f606c',local_dir=args.output/repo,allow_patterns=patterns)
