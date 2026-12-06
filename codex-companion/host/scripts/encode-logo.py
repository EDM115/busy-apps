import json
from pathlib import Path
import sys

from PIL import Image, ImageOps


def encode(root: Path):
    sys.path.insert(0, str(root))
    from seq2anim import BSBAnimConverter

    source = sorted((root / "source").glob("frame_*.png"))
    bounds = None
    for path in source:
        with Image.open(path) as frame:
            box = frame.getbbox()
        if not box:
            continue
        if bounds is None:
            bounds = box
        else:
            bounds = (min(bounds[0], box[0]), min(bounds[1], box[1]), max(bounds[2], box[2]), max(bounds[3], box[3]))
    if bounds is None:
        raise ValueError("The GIF has no visible logo frames")

    size = 16
    tiles = []
    for path in source:
        with Image.open(path) as frame:
            logo = ImageOps.contain(frame.crop(bounds).convert("RGBa"), (size, size), Image.Resampling.LANCZOS)
        tile = Image.new("RGBa", (size, size))
        tile.paste(logo, ((size - logo.width) // 2, (size - logo.height) // 2))
        tiles.append(tile)

    frames = root / "frames"
    frames.mkdir()
    pixels = [tile.tobytes() for tile in tiles]
    idle = next(index for index, tile in enumerate(tiles) if tile.convert("RGBA").getbbox())
    for index, tile in enumerate(tiles):
        following = (index + 1) % len(tiles)
        # Blend the last repeated frame into the next frame, including at the loop seam
        if pixels[index] == pixels[index - 1] and pixels[index] != pixels[following]:
            tile = Image.blend(tile, tiles[following], 0.5)
        tile.convert("RGBA").save(frames / f"frame_{index}.png")

    meta = {"fps": 60, "color_mode": "argb8888", "sections": [{"name": "idle", "start": idle, "end": idle}]}
    (frames / "meta.json").write_text(json.dumps(meta))
    BSBAnimConverter().convert_dir(frames, root / "logo.anim")


if __name__ == "__main__":
    encode(Path(sys.argv[1]))
