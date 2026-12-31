"""零外部依赖纯 Python ISO/IEC 18004 二维码 SVG 生成器（Byte 模式，ECC-M，版本 1-10）。"""
from __future__ import annotations

import html

# (version, total_codewords, ec_codewords_per_block, num_blocks_g1, data_cw_g1, num_blocks_g2, data_cw_g2, align_pos)
_QR_SPEC_M: list[tuple[int, int, int, int, int, int, int, tuple[int, ...]]] = [
    (1, 26, 10, 1, 16, 0, 0, ()),
    (2, 44, 16, 1, 28, 0, 0, (6, 18)),
    (3, 70, 26, 1, 44, 0, 0, (6, 22)),
    (4, 100, 18, 2, 32, 0, 0, (6, 26)),
    (5, 134, 24, 2, 43, 0, 0, (6, 30)),
    (6, 172, 16, 4, 27, 0, 0, (6, 34)),
    (7, 196, 18, 4, 31, 0, 0, (6, 22, 38)),
    (8, 242, 22, 2, 38, 2, 39, (6, 24, 42)),
    (9, 292, 22, 3, 36, 2, 37, (6, 26, 46)),
    (10, 346, 26, 4, 43, 1, 44, (6, 28, 50)),
]

# GF(256) 本原多项式 0x11D 查找表
_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_gen_poly(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        nxt = [0] * (len(poly) + 1)
        factor = _EXP[i]
        for j, coeff in enumerate(poly):
            nxt[j] ^= coeff
            nxt[j + 1] ^= _gf_mul(coeff, factor)
        poly = nxt
    return poly


def _rs_remainder(data: list[int], ec_len: int) -> list[int]:
    gen = _rs_gen_poly(ec_len)
    res = list(data) + [0] * ec_len
    for i in range(len(data)):
        coef = res[i]
        if coef != 0:
            for j, g in enumerate(gen):
                res[i + j] ^= _gf_mul(g, coef)
    return res[len(data):]


def _encode_data(payload: bytes) -> tuple[int, list[int]]:
    n = len(payload)
    spec = None
    for row in _QR_SPEC_M:
        cap = row[3] * row[4] + row[5] * row[6]
        count_bits = 8 if row[0] < 10 else 16
        if 4 + count_bits + n * 8 <= cap * 8:
            spec = row
            break
    if spec is None:
        raise ValueError(f"二维码内容过长（{n} 字节），超出版本 1-10 容量（最多 213 字节）")

    ver, _total_cw, ec_cw, nb1, dc1, nb2, dc2, _align = spec
    cap_cw = nb1 * dc1 + nb2 * dc2
    bits: list[int] = []

    def push(val: int, width: int) -> None:
        for shift in range(width - 1, -1, -1):
            bits.append((val >> shift) & 1)

    push(0b0100, 4)  # Byte 模式
    push(n, count_bits)
    for byte_val in payload:
        push(byte_val, 8)

    max_bits = cap_cw * 8
    term = min(4, max_bits - len(bits))
    push(0, term)
    while len(bits) % 8 != 0:
        bits.append(0)

    data_cw: list[int] = []
    for i in range(0, len(bits), 8):
        val = 0
        for bit in bits[i : i + 8]:
            val = (val << 1) | bit
        data_cw.append(val)

    pad_bytes = (0xEC, 0x11)
    pi = 0
    while len(data_cw) < cap_cw:
        data_cw.append(pad_bytes[pi & 1])
        pi += 1

    blocks_data: list[list[int]] = []
    blocks_ec: list[list[int]] = []
    idx = 0
    for count, dlen in ((nb1, dc1), (nb2, dc2)):
        for _ in range(count):
            blk = data_cw[idx : idx + dlen]
            idx += dlen
            blocks_data.append(blk)
            blocks_ec.append(_rs_remainder(blk, ec_cw))

    codewords: list[int] = []
    max_d = max(len(b) for b in blocks_data)
    for i in range(max_d):
        for blk in blocks_data:
            if i < len(blk):
                codewords.append(blk[i])
    for i in range(ec_cw):
        for ec in blocks_ec:
            codewords.append(ec[i])
    return ver, codewords


def _format_bits(mask: int) -> int:
    # ECC M = 0b00
    data = (0b00 << 3) | mask
    rem = data << 10
    poly = 0b10100110111
    for i in range(4, -1, -1):
        if rem & (1 << (i + 10)):
            rem ^= poly << i
    return ((data << 10) | rem) ^ 0b101010000010010


def _build_matrix(ver: int, codewords: list[int]) -> list[list[int]]:
    size = ver * 4 + 17
    mat = [[-1] * size for _ in range(size)]
    func = [[False] * size for _ in range(size)]

    def set_fn(r: int, c: int, val: int) -> None:
        if 0 <= r < size and 0 <= c < size:
            mat[r][c] = val
            func[r][c] = True

    def draw_finder(r0: int, c0: int) -> None:
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = r0 + dr, c0 + dc
                if not (0 <= r < size and 0 <= c < size):
                    continue
                if dr in (-1, 7) or dc in (-1, 7):
                    set_fn(r, c, 0)
                elif dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4):
                    set_fn(r, c, 1)
                else:
                    set_fn(r, c, 0)

    draw_finder(0, 0)
    draw_finder(0, size - 7)
    draw_finder(size - 7, 0)

    for i in range(8, size - 8):
        bit = 1 if i % 2 == 0 else 0
        set_fn(6, i, bit)
        set_fn(i, 6, bit)

    align_pos = _QR_SPEC_M[ver - 1][7]
    for r in align_pos:
        for c in align_pos:
            # 版本 7 起中间的校正图形应覆盖时序线，只跳过三个定位图形。
            if (r, c) in ((6, 6), (6, size - 7), (size - 7, 6)):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    val = 1 if (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0)) else 0
                    set_fn(r + dr, c + dc, val)

    if ver >= 7:
        # 两份对称的 BCH 版本信息必须在填数据前占位。
        remainder = ver << 12
        for shift in range(5, -1, -1):
            if remainder & (1 << (shift + 12)):
                remainder ^= 0x1F25 << shift
        version_bits = (ver << 12) | remainder
        for i in range(18):
            r, c = i // 3, size - 11 + i % 3
            bit = (version_bits >> i) & 1
            set_fn(r, c, bit)
            set_fn(c, r, bit)

    set_fn(4 * ver + 9, 8, 1)

    for i in range(9):
        if i != 6:
            set_fn(8, i, 0)
            set_fn(i, 8, 0)
    for i in range(8):
        set_fn(8, size - 1 - i, 0)
    for i in range(7):
        set_fn(size - 1 - i, 8, 0)

    all_bits: list[int] = []
    for cw in codewords:
        for s in range(7, -1, -1):
            all_bits.append((cw >> s) & 1)

    bi = 0
    up = True
    col = size - 1
    while col > 0:
        if col == 6:
            col -= 1
        rows = range(size - 1, -1, -1) if up else range(size)
        for r in rows:
            for dc in (0, -1):
                c = col + dc
                if not func[r][c]:
                    mat[r][c] = all_bits[bi] if bi < len(all_bits) else 0
                    bi += 1
        up = not up
        col -= 2

    def mask_cond(m: int, r: int, c: int) -> bool:
        if m == 0:
            return (r + c) % 2 == 0
        if m == 1:
            return r % 2 == 0
        if m == 2:
            return c % 3 == 0
        if m == 3:
            return (r + c) % 3 == 0
        if m == 4:
            return ((r // 2) + (c // 3)) % 2 == 0
        if m == 5:
            return ((r * c) % 2 + (r * c) % 3) == 0
        if m == 6:
            return (((r * c) % 2 + (r * c) % 3) % 2) == 0
        return (((r + c) % 2 + (r * c) % 3) % 2) == 0

    def apply_mask(m: int) -> list[list[int]]:
        grid = [row[:] for row in mat]
        for r in range(size):
            for c in range(size):
                if not func[r][c] and mask_cond(m, r, c):
                    grid[r][c] ^= 1
        fmt = _format_bits(m)
        # 格式信息低位从左上竖列、右上横行起始，两份副本各写满 15 位。
        for i in range(6):
            grid[i][8] = (fmt >> i) & 1
        grid[7][8] = (fmt >> 6) & 1
        grid[8][8] = (fmt >> 7) & 1
        grid[8][7] = (fmt >> 8) & 1
        for i in range(9, 15):
            grid[8][14 - i] = (fmt >> i) & 1
        for i in range(8):
            grid[8][size - 1 - i] = (fmt >> i) & 1
        for i in range(8, 15):
            grid[size - 15 + i][8] = (fmt >> i) & 1
        return grid

    def penalty(grid: list[list[int]]) -> int:
        score = 0
        for r in range(size):
            run = 1
            for c in range(1, size):
                if grid[r][c] == grid[r][c - 1]:
                    run += 1
                else:
                    if run >= 5:
                        score += 3 + (run - 5)
                    run = 1
            if run >= 5:
                score += 3 + (run - 5)
        for c in range(size):
            run = 1
            for r in range(1, size):
                if grid[r][c] == grid[r - 1][c]:
                    run += 1
                else:
                    if run >= 5:
                        score += 3 + (run - 5)
                    run = 1
            if run >= 5:
                score += 3 + (run - 5)
        for r in range(size - 1):
            for c in range(size - 1):
                v = grid[r][c]
                if v == grid[r][c + 1] == grid[r + 1][c] == grid[r + 1][c + 1]:
                    score += 3
        dark = sum(sum(row) for row in grid)
        pct = abs((dark * 100) / (size * size) - 50)
        score += int(pct // 5) * 10
        return score

    best_grid = None
    best_score = 1 << 30
    for m in range(8):
        grid = apply_mask(m)
        sc = penalty(grid)
        if sc < best_score:
            best_score = sc
            best_grid = grid
    assert best_grid is not None
    return best_grid


def make_qr_svg(text: str, size_px: int = 180, dark: str = "#0F172A", light: str = "#FFFFFF") -> str:
    """将任意文本编码为矢量 SVG 二维码。"""
    ver, codewords = _encode_data(text.encode("utf-8"))
    grid = _build_matrix(ver, codewords)
    n = len(grid)
    quiet = 4
    vb = n + quiet * 2
    rects = [
        f'<rect x="{c + quiet}" y="{r + quiet}" width="1" height="1"/>'
        for r, row in enumerate(grid)
        for c, val in enumerate(row)
        if val
    ]
    safe_title = html.escape(text)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size_px}" height="{size_px}" '
        f'viewBox="0 0 {vb} {vb}" shape-rendering="crispEdges" role="img" aria-label="{safe_title}">'
        f'<rect width="{vb}" height="{vb}" fill="{light}"/>'
        f'<g fill="{dark}">{"".join(rects)}</g>'
        f"</svg>"
    )
