#!/usr/bin/env python3
"""
生成两套 Atom 风格迷你紧凑像素角色精灵表（atom-bot 与 atom-ghost）。
仅依赖 Python 标准库（zlib / struct / json），零外部依赖。
每帧逻辑分辨率 24x24，放大 4 倍输出 96x96（8 列 × 9 行 = 768x864 RGBA PNG）。
"""

import json
import os
import struct
import zlib

FRAME_LOGIC = 24
SCALE = 4
FRAME_PX = FRAME_LOGIC * SCALE  # 96
COLS = 8
ROWS = 9
IMG_W = FRAME_PX * COLS  # 768
IMG_H = FRAME_PX * ROWS  # 864


def write_png(path: str, width: int, height: int, rgba_rows: list[bytes]) -> None:
    """将 RGBA 像素数据写入标准 PNG 文件。"""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, level=9))
        + chunk(b"IEND", b"")
    )
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png)


class PixelCanvas:
    """24x24 逻辑像素画布，支持整数坐标绘制与缩放导出。"""

    def __init__(self, w: int = FRAME_LOGIC, h: int = FRAME_LOGIC):
        self.w = w
        self.h = h
        self.grid = [[(0, 0, 0, 0) for _ in range(w)] for _ in range(h)]

    def px(self, x: int, y: int, color: tuple[int, int, int, int]) -> None:
        if 0 <= x < self.w and 0 <= y < self.h:
            self.grid[y][x] = color

    def rect(self, x: int, y: int, w: int, h: int, color: tuple[int, int, int, int]) -> None:
        for dy in range(h):
            for dx in range(w):
                self.px(x + dx, y + dy, color)

    def hline(self, x: int, y: int, length: int, color: tuple[int, int, int, int]) -> None:
        for dx in range(length):
            self.px(x + dx, y, color)


def render_sheet(draw_frame_fn) -> list[bytes]:
    """按 8x9 网格渲染整张精灵表并返回逐行 RGBA 字节。"""
    full = [bytearray(IMG_W * 4) for _ in range(IMG_H)]
    for row in range(ROWS):
        for col in range(COLS):
            c = PixelCanvas()
            draw_frame_fn(c, row, col)
            ox = col * FRAME_PX
            oy = row * FRAME_PX
            for ly in range(FRAME_LOGIC):
                for lx in range(FRAME_LOGIC):
                    r, g, b, a = c.grid[ly][lx]
                    if a == 0:
                        continue
                    for sy in range(SCALE):
                        row_buf = full[oy + ly * SCALE + sy]
                        base = (ox + lx * SCALE) * 4
                        for sx in range(SCALE):
                            idx = base + sx * 4
                            row_buf[idx] = r
                            row_buf[idx + 1] = g
                            row_buf[idx + 2] = b
                            row_buf[idx + 3] = a
    return [bytes(r) for r in full]


def draw_atom_bot(c: PixelCanvas, row: int, col: int) -> None:
    """绘制 atom-bot：圆润像素太空小机器人，带发光天线与多状态表情屏。"""
    OUT = (26, 28, 44, 255)
    BODY = (232, 240, 254, 255)
    SHADE = (182, 198, 232, 255)
    VISOR = (24, 32, 56, 255)
    CYAN = (76, 224, 255, 255)
    BLUE = (91, 124, 250, 255)
    AMBER = (255, 184, 64, 255)
    GREEN = (74, 222, 128, 255)
    RED = (255, 92, 92, 255)
    PINK = (255, 118, 174, 255)
    WHITE = (255, 255, 255, 255)
    SHADOW = (26, 28, 44, 55)

    # 垂直弹跳与水平位移
    dy = 0
    dx = 0
    if row == 0:  # idle
        dy = -1 if col in (2, 3) else 0
    elif row == 1:  # running-right
        dy = -1 if col % 2 == 1 else 0
        dx = 1 if col % 4 in (1, 2) else 0
    elif row == 2:  # running-left
        dy = -1 if col % 2 == 1 else 0
        dx = -1 if col % 4 in (1, 2) else 0
    elif row == 3:  # waving
        dy = -1 if col % 2 == 1 else 0
    elif row == 4:  # jumping / happy
        dy = [0, -2, -4, -3, -1, 0, -2, 0][col]
    elif row == 5:  # failed
        dx = -1 if col % 2 == 0 else 1
    elif row == 6:  # waiting / needs_input
        dy = -1 if col in (1, 2, 5) else 0
    elif row == 7:  # coding / running
        dy = -1 if col % 2 == 0 else 0
    elif row == 8:  # thinking / review
        dy = -1 if col in (2, 3, 4) else 0

    # 地面微阴影
    c.hline(7, 22, 10, SHADOW)

    bx = 5 + dx
    by = 6 + dy

    # 天线
    ant_color = CYAN
    if row == 5:
        ant_color = RED
    elif row == 6:
        ant_color = AMBER
    elif row in (3, 4):
        ant_color = GREEN
    elif row == 8:
        ant_color = BLUE if col % 2 == 0 else CYAN

    c.px(bx + 7, by - 2, OUT)
    c.px(bx + 7, by - 1, OUT)
    c.rect(bx + 6, by - 4, 3, 2, ant_color)
    c.px(bx + 7, by - 4, WHITE if col % 2 == 0 else ant_color)

    # 头部外框与主体（14x11 圆角方块）
    c.rect(bx + 1, by, 12, 1, OUT)
    c.rect(bx, by + 1, 14, 9, OUT)
    c.rect(bx + 1, by + 10, 12, 1, OUT)
    c.rect(bx + 1, by + 1, 12, 9, BODY)
    c.hline(bx + 1, by + 9, 12, SHADE)
    c.hline(bx + 2, by + 1, 10, WHITE)

    # 左右小耳朵
    c.rect(bx - 1, by + 4, 1, 3, OUT)
    c.rect(bx + 14, by + 4, 1, 3, OUT)

    # 电子屏幕脸部
    c.rect(bx + 2, by + 3, 10, 5, VISOR)

    # 眼睛与表情
    eye_c = CYAN
    if row == 0:  # idle 偶尔眨眼
        if col == 4:
            c.hline(bx + 4, by + 5, 2, eye_c)
            c.hline(bx + 8, by + 5, 2, eye_c)
        else:
            c.rect(bx + 4, by + 4, 2, 3, eye_c)
            c.rect(bx + 8, by + 4, 2, 3, eye_c)
            c.px(bx + 4, by + 4, WHITE)
            c.px(bx + 8, by + 4, WHITE)
    elif row == 1:  # running-right 眼睛看右
        c.rect(bx + 5, by + 4, 2, 3, CYAN)
        c.rect(bx + 9, by + 4, 2, 3, CYAN)
    elif row == 2:  # running-left 眼睛看左
        c.rect(bx + 3, by + 4, 2, 3, CYAN)
        c.rect(bx + 7, by + 4, 2, 3, CYAN)
    elif row in (3, 4):  # waving / happy 弯弯笑眼
        c.px(bx + 3, by + 5, GREEN)
        c.px(bx + 4, by + 4, GREEN)
        c.px(bx + 5, by + 5, GREEN)
        c.px(bx + 8, by + 5, GREEN)
        c.px(bx + 9, by + 4, GREEN)
        c.px(bx + 10, by + 5, GREEN)
        # 腮红
        c.px(bx + 2, by + 6, PINK)
        c.px(bx + 11, by + 6, PINK)
    elif row == 5:  # failed X 眼
        for ox in (3, 8):
            c.px(bx + ox, by + 4, RED)
            c.px(bx + ox + 2, by + 4, RED)
            c.px(bx + ox + 1, by + 5, RED)
            c.px(bx + ox, by + 6, RED)
            c.px(bx + ox + 2, by + 6, RED)
    elif row == 6:  # waiting 琥珀大眼 + 头上小问号
        c.rect(bx + 4, by + 4, 2, 3, AMBER)
        c.rect(bx + 8, by + 4, 2, 3, AMBER)
        # 问号闪烁
        if col % 2 == 0:
            c.hline(bx + 12, by - 3, 2, AMBER)
            c.px(bx + 13, by - 2, AMBER)
            c.px(bx + 12, by - 1, AMBER)
    elif row == 7:  # coding 专注代码滚动光条
        c.rect(bx + 3, by + 4, 2, 2, CYAN)
        c.rect(bx + 9, by + 4, 2, 2, CYAN)
        bar_x = bx + 3 + (col % 5)
        c.hline(bar_x, by + 7, 3, GREEN)
    elif row == 8:  # thinking 三个思考脉冲点
        dot_idx = col % 3
        for i in range(3):
            dc = WHITE if i == dot_idx else BLUE
            c.rect(bx + 3 + i * 3, by + 5, 2, 2, dc)

    # 躯干与小脚
    c.rect(bx + 3, by + 11, 8, 4, OUT)
    c.rect(bx + 4, by + 11, 6, 3, BODY)
    c.rect(bx + 6, by + 12, 2, 1, ant_color)  # 胸口核心灯

    # 小手臂（招手/敲键盘动态）
    if row == 3:  # 右手高举招手
        arm_y = by + 9 if col % 2 == 0 else by + 10
        c.rect(bx + 12, arm_y, 2, 3, OUT)
        c.px(bx + 12, arm_y + 1, BODY)
        c.rect(bx + 1, by + 11, 2, 3, OUT)
    elif row == 7:  # 双手交替敲键盘
        ly = by + 11 if col % 2 == 0 else by + 12
        ry = by + 12 if col % 2 == 0 else by + 11
        c.rect(bx + 1, ly, 2, 2, OUT)
        c.rect(bx + 11, ry, 2, 2, OUT)
    else:
        c.rect(bx + 1, by + 11, 2, 3, OUT)
        c.rect(bx + 11, by + 11, 2, 3, OUT)

    # 小脚交替步态
    if row in (1, 2):
        lf = 1 if col % 2 == 0 else 0
        rf = 0 if col % 2 == 0 else 1
        c.rect(bx + 4, by + 15 - lf, 2, 2, OUT)
        c.rect(bx + 8, by + 15 - rf, 2, 2, OUT)
    else:
        c.rect(bx + 4, by + 15, 2, 2, OUT)
        c.rect(bx + 8, by + 15, 2, 2, OUT)


def draw_atom_ghost(c: PixelCanvas, row: int, col: int) -> None:
    """绘制 atom-ghost：圆润像素星云小幽灵，轻盈悬浮。"""
    OUT = (38, 34, 66, 255)
    BODY = (238, 234, 255, 255)
    TINT = (196, 181, 253, 255)
    WHITE = (255, 255, 255, 255)
    EYE = (34, 30, 58, 255)
    CYAN = (56, 189, 248, 255)
    PINK = (244, 114, 182, 255)
    AMBER = (251, 191, 36, 255)
    GREEN = (74, 222, 128, 255)
    RED = (248, 113, 113, 255)
    SHADOW = (38, 34, 66, 48)

    dy = [-1, -2, -1, 0, -1, -2, -1, 0][col]
    dx = 0
    if row == 1:
        dx = 1 if col % 2 == 0 else 2
    elif row == 2:
        dx = -1 if col % 2 == 0 else -2
    elif row == 4:
        dy = [0, -3, -4, -3, -1, 0, -2, 0][col]
    elif row == 5:
        dx = -1 if col % 2 == 0 else 1
        dy = 0

    c.hline(7, 22, 10, SHADOW)

    bx = 6 + dx
    by = 6 + dy

    # 幽灵圆顶与主体（12x13）
    c.hline(bx + 3, by, 6, OUT)
    c.hline(bx + 2, by + 1, 8, OUT)
    c.hline(bx + 1, by + 2, 10, OUT)
    c.rect(bx, by + 3, 12, 9, OUT)
    # 内部填充
    c.hline(bx + 3, by + 1, 6, WHITE)
    c.hline(bx + 2, by + 2, 8, BODY)
    c.rect(bx + 1, by + 3, 10, 8, BODY)
    c.hline(bx + 1, by + 10, 10, TINT)

    # 底部波浪裙摆（按帧飘动）
    wave = col % 2
    for i in range(4):
        wx = bx + i * 3
        wy = by + 12 + (1 if (i + wave) % 2 == 0 else 0)
        c.rect(wx, by + 11, 3, 1, TINT)
        c.rect(wx, wy, 2, 1, OUT)

    # 腮红
    c.px(bx + 2, by + 7, PINK)
    c.px(bx + 9, by + 7, PINK)

    # 表情
    if row == 0:
        if col == 5:
            c.hline(bx + 3, by + 6, 2, EYE)
            c.hline(bx + 7, by + 6, 2, EYE)
        else:
            c.rect(bx + 3, by + 5, 2, 3, EYE)
            c.rect(bx + 7, by + 5, 2, 3, EYE)
            c.px(bx + 3, by + 5, WHITE)
            c.px(bx + 7, by + 5, WHITE)
    elif row == 1:
        c.rect(bx + 4, by + 5, 2, 3, EYE)
        c.rect(bx + 8, by + 5, 2, 3, EYE)
    elif row == 2:
        c.rect(bx + 2, by + 5, 2, 3, EYE)
        c.rect(bx + 6, by + 5, 2, 3, EYE)
    elif row in (3, 4):
        c.px(bx + 3, by + 6, EYE)
        c.px(bx + 4, by + 5, EYE)
        c.px(bx + 7, by + 5, EYE)
        c.px(bx + 8, by + 6, EYE)
        # 头顶小星星
        c.px(bx + 6, by - 2, GREEN if col % 2 == 0 else AMBER)
    elif row == 5:
        for ox in (3, 7):
            c.px(bx + ox, by + 5, RED)
            c.px(bx + ox + 1, by + 6, RED)
            c.px(bx + ox + 1, by + 5, RED)
            c.px(bx + ox, by + 6, RED)
    elif row == 6:
        c.rect(bx + 3, by + 5, 2, 3, EYE)
        c.rect(bx + 7, by + 5, 2, 3, EYE)
        c.rect(bx + 5, by + 8, 2, 2, AMBER)
        if col % 2 == 0:
            c.rect(bx + 10, by - 2, 2, 2, AMBER)
    elif row == 7:
        c.rect(bx + 3, by + 5, 2, 2, CYAN)
        c.rect(bx + 7, by + 5, 2, 2, CYAN)
        # 环绕代码光点
        sx = bx + (col * 2) % 10
        c.px(sx, by - 2, CYAN)
        c.px(bx + 11 - (col % 6), by - 1, GREEN)
    elif row == 8:
        c.rect(bx + 3, by + 5, 2, 2, EYE)
        c.rect(bx + 7, by + 5, 2, 2, EYE)
        # 思考小圆点浮在右上
        for i in range(3):
            if i <= (col % 3):
                c.px(bx + 10 + i, by - 1 - i, CYAN)


def build_manifest(pet_id: str, display_name: str, description: str) -> dict:
    """构建标准扩展 PetManifest（含 12 种细分状态）。"""
    return {
        "version": 2,
        "id": pet_id,
        "name": pet_id,
        "display_name": display_name,
        "displayName": display_name,
        "description": description,
        "frame": [FRAME_PX, FRAME_PX],
        "cols": COLS,
        "rows": ROWS,
        "sheet": "spritesheet.png",
        "spritesheetPath": "spritesheet.png",
        "states": {
            "idle": {"row": 0, "frames": 6, "fps": 6},
            "thinking": {"row": 8, "frames": 6, "fps": 7},
            "reading": {"row": 8, "frames": 6, "fps": 8},
            "searching": {"row": 8, "frames": 6, "fps": 9},
            "coding": {"row": 7, "frames": 6, "fps": 10},
            "running": {"row": 7, "frames": 6, "fps": 10},
            "subagent": {"row": 7, "frames": 6, "fps": 11},
            "command": {
                "row": 1,
                "frames": 8,
                "fps": 11,
                "alt": {"row": 2, "frames": 8, "fps": 11},
                "altEverySeconds": 2.5,
            },
            "needs_input": {"row": 6, "frames": 6, "fps": 7},
            "ready": {
                "row": 4,
                "frames": 6,
                "fps": 10,
                "alt": {"row": 3, "frames": 4, "fps": 7},
                "altEverySeconds": 1.4,
                "once": True,
                "then": "idle",
            },
            "happy": {"row": 4, "frames": 6, "fps": 11, "once": True, "then": "idle"},
            "blocked": {"row": 5, "frames": 8, "fps": 8},
            "sleep": {"row": 0, "frames": 6, "fps": 2},
        },
    }


def main() -> None:
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "pets")
    specs = [
        (
            "atom-bot",
            "星核机灵",
            "Atom 风格紧凑像素小机器人，带发光天线与实时状态表情屏。",
            draw_atom_bot,
        ),
        (
            "atom-ghost",
            "星云小幽",
            "Atom 风格轻量悬浮像素小幽灵，适配输入框上方贴合伴随。",
            draw_atom_ghost,
        ),
    ]
    for pet_id, title, desc, fn in specs:
        out_dir = os.path.join(root, pet_id)
        os.makedirs(out_dir, exist_ok=True)
        rows = render_sheet(fn)
        write_png(os.path.join(out_dir, "spritesheet.png"), IMG_W, IMG_H, rows)
        with open(os.path.join(out_dir, "pet.json"), "w", encoding="utf-8") as f:
            json.dump(build_manifest(pet_id, title, desc), f, ensure_ascii=False, indent=2)
        print(f"generated {pet_id} -> {out_dir}")


if __name__ == "__main__":
    main()
