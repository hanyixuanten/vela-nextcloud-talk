"""PNG chunk writer shared by scripts/gen-bg.py and scripts/gen-icon.py."""

import struct
import zlib


def chunk(kind, payload):
    body = kind + payload
    return (
        struct.pack(">I", len(payload))
        + body
        + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
    )
