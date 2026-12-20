#!/usr/bin/env python3
"""把原始照片处理成适合网页挂件的大小（长边 900px、JPEG、单张不超过 300KB）。

用法：
    python scripts/prepare-private-photos.py <原始照片目录> <构建输出目录>

输出：
    <构建输出目录>/photos/01.jpg ...（按文件名排序）
"""
import io
import os
import sys

from PIL import Image, ImageOps

MAX_SIDE = 900
MAX_BYTES = 300 * 1024
MAX_PHOTOS = 25


def convert_to_rgb(image):
    if image.mode == "RGB":
        return image
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        background = Image.new("RGB", rgba.size, (9, 7, 12))
        background.paste(rgba, mask=rgba.split()[-1])
        return background
    return image.convert("RGB")


def encode_jpeg(image):
    quality = 82
    while True:
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=quality, optimize=True, progressive=True)
        data = buffer.getvalue()
        if len(data) <= MAX_BYTES or quality <= 45:
            return data
        quality -= 5


def main():
    if len(sys.argv) != 3:
        print("用法: python prepare-private-photos.py <原始照片目录> <构建输出目录>", file=sys.stderr)
        sys.exit(2)

    source_dir = sys.argv[1]
    build_dir = sys.argv[2]
    photo_dir = os.path.join(build_dir, "photos")
    os.makedirs(photo_dir, exist_ok=True)

    names = sorted(
        name
        for name in os.listdir(source_dir)
        if name.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))
        and os.path.isfile(os.path.join(source_dir, name))
    )
    if not names:
        print("没有找到照片", file=sys.stderr)
        sys.exit(1)
    if len(names) > MAX_PHOTOS:
        print(f"照片数量 {len(names)} 超过上限 {MAX_PHOTOS}", file=sys.stderr)
        sys.exit(1)

    for old in os.listdir(photo_dir):
        if old.lower().endswith((".jpg", ".jpeg")):
            os.remove(os.path.join(photo_dir, old))

    total = 0
    for index, name in enumerate(names, 1):
        source = os.path.join(source_dir, name)
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image)
            image = convert_to_rgb(image)
            image.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
            data = encode_jpeg(image)
        target = os.path.join(photo_dir, f"{index:02d}.jpg")
        with open(target, "wb") as handle:
            handle.write(data)
        total += len(data)
        print(f"{index:02d}.jpg <- {name} ({image.width}x{image.height}, {len(data) // 1024}KB)")

    print(f"完成：{len(names)} 张照片，合计 {total // 1024}KB")


if __name__ == "__main__":
    main()
