"""Prepare pinned M2M100 ONNX assets for packaging. Use --offline to require a verified local cache."""
import argparse
import hashlib
from http.client import HTTPException
from pathlib import Path
import tempfile
import time
from urllib.request import urlopen

REVISION = "9c374f0b7aca709787cea97b047bfbbd1559d177"
BASE = f"https://huggingface.co/Xenova/m2m100_418M/resolve/{REVISION}/"
# The ONNX digests are from the Git LFS pointers. For ordinary Git files, SHA-256
# was computed after checking size and Git blob identity against the pinned tree.
FILES = {
    "config.json": (908, "1dbdf77ddc7809acd4c54ccf0eab46f840b40174afb1b6f6de8787244e832938"),
    "generation_config.json": (233, "722210dd0bee7bef4e8e7f9a8574d8c56a2dfff723d73f390ce67892740b9009"),
    "special_tokens_map.json": (1559, "009ea667e0ca903c10dac22cf7ae3a3a0b173ff33f8c64154fddd8c043805622"),
    "tokenizer_config.json": (1813, "bacfd4b9da25a61e01f17abe660465f616c9a1a3f5e23ab9ad3326c3788f2d9f"),
    "tokenizer.json": (7988527, "03d9e111731c2d71f39a2c2a88499743e4c251385d07f0384b4349a23ba54363"),
    "onnx/decoder_model_merged_quantized.onnx": (
        344128178, "007654bcabb6cea6fd3bde34ce933137b431330b3755781145d7b6906270b45a"),
    "onnx/encoder_model_quantized.onnx": (
        287856370, "13a94e354a9140764eb81102d77d3ec6952d796e6f113c651eeb3c3443da0386"),
}
NOTICE = Path(__file__).with_name("MODEL-LICENSE.txt")


def verified(stream, size, expected, output=None):
    digest = hashlib.sha256()
    while block := stream.read(1024 * 1024):
        size -= len(block)
        if size < 0:
            return False
        digest.update(block)
        if output is not None:
            output.write(block)
    return size == 0 and digest.hexdigest() == expected


def install(path, source, size, expected):
    # Close the file before replacement on Windows. A failed download never
    # replaces the existing file, and the temporary name is unique per process.
    output = tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", delete=False)
    temp = Path(output.name)
    try:
        with output:
            if not verified(source, size, expected, output):
                raise ValueError(f"Size or SHA-256 mismatch for {path.name}")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def prepare(output, offline=False):
    output.mkdir(parents=True, exist_ok=True)
    notice = NOTICE.read_bytes()
    assets = {NOTICE.name: (len(notice), hashlib.sha256(notice).hexdigest()), **FILES}
    for name, (size, digest) in assets.items():
        path = output / name
        if path.is_symlink() or path.parent.is_symlink():
            raise ValueError(f"Refusing a linked model path: {path}")
        if path.is_file() and path.stat().st_size == size:
            with path.open("rb") as stream:
                if verified(stream, size, digest):
                    print(f"Verified {name}")
                    continue
        if name == NOTICE.name:
            with NOTICE.open("rb") as source:
                install(path, source, size, digest)
            continue
        if offline:
            raise ValueError(f"Missing or corrupt cached asset: {name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(3):
            print(f"Downloading {name} ({size} bytes)", flush=True)
            try:
                with urlopen(BASE + name, timeout=120) as source:
                    if source.status != 200 or not source.url.startswith("https://"):
                        raise ValueError(f"Unexpected response for {name}")
                    install(path, source, size, digest)
                break
            except (HTTPException, OSError) as error:
                if attempt == 2:
                    raise OSError(f"Could not fetch {name}: {error}") from error
                time.sleep(2 ** attempt)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Dedicated model directory outside the source tree")
    parser.add_argument("--offline", action="store_true", help="Verify cached model files without any network requests")
    args = parser.parse_args()
    try:
        prepare(args.output, args.offline)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"{exc}\n")
