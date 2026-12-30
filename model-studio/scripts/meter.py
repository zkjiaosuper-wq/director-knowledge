"""Read-only inspection of two image patches on a non-interlaced PNG."""
# Adapted from three-portrait-direction/scripts/meter.py for pixel coordinates.
import argparse
import json
import struct
import zlib
from pathlib import Path


def paeth(a, b, c):
    p = a + b - c
    return min((a, b, c), key=lambda t: abs(p - t))


def rows(path):
    if not path.is_file() or path.stat().st_size > 128 * 1024 * 1024:
        raise ValueError("Expected a local PNG up to 128 MiB")
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("Expected PNG")
    pos, compressed = 8, bytearray()
    width = None
    while pos + 12 <= len(data):
        length, tag = struct.unpack_from(">I4s", data, pos)
        payload = data[pos + 8:pos + 8 + length]
        pos += length + 12
        if pos > len(data) or zlib.crc32(tag + payload) != struct.unpack_from(">I", data, pos-4)[0]:
            raise ValueError("Invalid PNG chunk")
        if width is None and (tag != b"IHDR" or len(payload) != 13):
            raise ValueError("Invalid PNG header")
        if tag == b"IHDR":
            if width is not None:
                raise ValueError("Duplicate PNG header")
            width, height, depth, kind, comp, flt, interlace = struct.unpack(">IIBBBBB",payload)
            if depth != 8 or kind not in (2, 6) or comp or flt or interlace:
                raise ValueError("Expected 8-bit RGB or RGBA, non-interlaced PNG")
            if width * height > 24000000 or not width or not height:
                raise ValueError("Unsupported size")
            nc = 3 if kind == 2 else 4
        elif tag == b"IDAT":
            compressed.extend(payload)
        elif tag == b"IEND":
            break
    else:
        raise ValueError("Missing IEND")
    stride = width * nc + 1
    expected = stride * height
    codec = zlib.decompressobj()
    buf = codec.decompress(compressed, expected + 1)
    if len(buf) != expected or not codec.eof:
        raise ValueError("PNG stream does not match dimensions")
    def decode():
        prev = bytearray(stride - 1)
        for y in range(height):
            start = y * stride
            mode = buf[start]
            if mode > 4:
                raise ValueError("Invalid row filter")
            line = bytearray(buf[start + 1:start + stride])
            if mode:
                for i in range(len(line)):
                    a = line[i - nc] if i >= nc else 0
                    b = prev[i]
                    c = prev[i - nc] if i >= nc else 0
                    val = a if mode == 1 else b if mode == 2 else (a+b)//2 if mode == 3 else paeth(a,b,c)
                    line[i] = (line[i] + val) & 255
            yield line
            prev = line
    return width, height, nc, decode()


def measure(path, crop, regions):
    w, h, nc, pixels = rows(path)
    x0, y0, cw, ch = crop or (0, 0, w, h)
    if min(x0, y0) < 0 or min(cw, ch) < 1 or x0+cw>w or y0+ch>h:
        raise ValueError("Crop outside image")
    rx = ry = regions[4]
    if min(rx,ry)<0:
        raise ValueError("Negative radius")
    boxes = []
    for i in (0, 2):
        x, y = regions[i:i+2]
        if x < rx or y < ry or x+rx >= cw or y+ry >= ch:
            raise ValueError("Patch outside crop")
        boxes.append((x+x0,y+y0))
    sums = [0,0]
    for j, line in enumerate(pixels):
        if j > max(b[1] for b in boxes)+ry:
            break
        for i,(x,y) in enumerate(boxes):
            if abs(j-y)<=ry:
                for k in range((x-rx)*nc,(x+rx+1)*nc,nc):
                    if nc==4 and line[k+3]!=255:
                        raise ValueError("Patch contains transparency")
                    sums[i] += 2126*line[k]+7152*line[k+1]+722*line[k+2]
    average = [round(v / ((2*rx+1)*(2*ry+1)*10000),2) for v in sums]
    return dict(file=path.name, centers=boxes, values=average, difference=round(average[0]-average[1],2))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("files", type=Path, nargs="+")
    p.add_argument("--crop", type=int, nargs=4, metavar=("X","Y","W","H"))
    p.add_argument("--regions", type=int, nargs=5, required=True,
                   metavar=("XA","YA","XB","YB","R"), help="pixel coordinates relative to crop, origin top left")
    args = p.parse_args()
    for path in args.files:
        try:
            print(json.dumps(measure(path, args.crop, args.regions), ensure_ascii=False))
        except (ValueError, OSError, zlib.error, struct.error) as exc:
            p.error(str(exc))
