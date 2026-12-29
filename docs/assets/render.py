"""외부 표면의 그림을 만든다 — README · SECURITY · CONTRIBUTING 이 싣는 SVG 전부.

SVG 를 손으로 고치지 않는다. 문안이나 배치는 여기서 고치고 다시 만든다.

    python -m venv .venv && .venv/bin/pip install fonttools==4.69.1 uharfbuzz==0.57.0
    .venv/bin/python docs/assets/render.py <글꼴 디렉터리>

글꼴은 IBM Plex(SIL OFL 1.1)이고 저장소에 두지 않는다. 아래 FONTS 의 파일을 https://github.com/google/fonts 의
ofl/ibmplexsans · ibmplexsanskr · ibmplexsansjp · ibmplexmono 에서 받는다. ibmplexsans 의 가변 글꼴은
IBMPlexSans-VF.ttf 로 이름을 바꿔 둔다.

글자는 전부 윤곽선으로 바꾼다 — 보는 사람의 PC 에 글꼴이 없어도 같은 모양이다. 칸을 넘치는 글은 조용히 자르지 않고
실패로 끝낸다.
"""

import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = Path(__file__).resolve().parent
LANGS = ("en", "ko", "ja")

FONTS = {
    ("en", 400): ("IBMPlexSans-VF.ttf", 400),
    ("en", 500): ("IBMPlexSans-VF.ttf", 500),
    ("en", 600): ("IBMPlexSans-VF.ttf", 600),
    ("ko", 400): ("IBMPlexSansKR-Regular.ttf", None),
    ("ko", 500): ("IBMPlexSansKR-Medium.ttf", None),
    ("ko", 600): ("IBMPlexSansKR-SemiBold.ttf", None),
    ("ja", 400): ("IBMPlexSansJP-Regular.ttf", None),
    ("ja", 500): ("IBMPlexSansJP-Medium.ttf", None),
    ("ja", 600): ("IBMPlexSansJP-SemiBold.ttf", None),
    ("mono", 400): ("IBMPlexMono-Regular.ttf", None),
    ("mono", 500): ("IBMPlexMono-Medium.ttf", None),
    ("mono", 600): ("IBMPlexMono-SemiBold.ttf", None),
}

DARK = dict(
    panel="#0B1424", card="#122036", line="#2A3D59", text="#E9EFF7", muted="#A3B5CA",
    accent="#2DD4BF", soft="#0F3A40", onaccent="#062423", stop="#FF9C8A", stopsoft="#3A2226",
)
LIGHT = dict(
    panel="#F5F8FB", card="#FFFFFF", line="#CBD7E4", text="#0B1A2E", muted="#4A5E76",
    accent="#0B7A75", soft="#DCF2EF", onaccent="#FFFFFF", stop="#B23A2C", stopsoft="#FBE9E6",
)
THEMES = {"dark": DARK, "light": LIGHT}


PROBLEMS = []


def problem(message):
    """넘친 자리를 모은다. 하나씩 멈추면 고칠 때마다 다시 돌려야 한다."""
    if message not in PROBLEMS:
        PROBLEMS.append(message)


class Face:
    """글꼴 하나. 글자를 배열하고 윤곽선을 꺼낸다."""

    def __init__(self, key, path, weight):
        self.key = f"{key[0]}{key[1]}"
        font = TTFont(path)
        if weight is not None:
            font = instancer.instantiateVariableFont(font, {"wght": weight, "wdth": 100})
        tmp = OUT / f".{self.key}.tmp.ttf"
        font.save(tmp)
        blob = hb.Blob(tmp.read_bytes())
        tmp.unlink()
        self.upem = font["head"].unitsPerEm
        self.names = font.getGlyphOrder()
        self.glyphs = font.getGlyphSet()
        self.shaper = hb.Font(hb.Face(blob))

    def shape(self, text):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(self.shaper, buf, {"kern": True, "liga": False})
        run, x = [], 0
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            if info.codepoint == 0:
                raise SystemExit(f"글꼴 {self.key} 에 없는 글자가 있다: {text!r}")
            run.append((info.codepoint, x + pos.x_offset))
            x += pos.x_advance
        return run, x

    def width(self, text, size):
        return self.shape(text)[1] * size / self.upem

    def outline(self, gid):
        pen = SVGPathPen(self.glyphs, ntos=lambda v: str(round(v)))
        self.glyphs[self.names[gid]].draw(pen)
        return pen.getCommands()


class Svg:
    def __init__(self, faces, lang, width, height, theme, title):
        self.faces, self.lang, self.w, self.h, self.c = faces, lang, width, height, theme
        self.title, self.body, self.defs = title, [], {}

    def face(self, weight=400, mono=False):
        return self.faces[("mono" if mono else self.lang, weight)]

    def rect(self, x, y, w, h, fill="none", stroke=None, r=10, sw=1.25, dash=None):
        extra = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ""
        extra += f' stroke-dasharray="{dash}"' if dash else ""
        self.body.append(f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="{r}" fill="{fill}"{extra}/>')

    def path(self, d, stroke, sw=1.75, fill="none", dash=None):
        extra = f' stroke-dasharray="{dash}"' if dash else ""
        self.body.append(
            f'<path d="{d}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round"{extra}/>'
        )

    def arrow(self, points, color, sw=1.75):
        """꺾은선 화살표. 마지막 두 점이 방향을 정한다."""
        (x1, y1), (x2, y2) = points[-2:]
        dx, dy = (x2 > x1) - (x2 < x1), (y2 > y1) - (y2 < y1)
        self.path("M" + "L".join(f"{x:g} {y:g}" for x, y in points), color, sw)
        a, b = 7, 5
        self.path(
            f"M{x2 - a * dx - b * dy:g} {y2 - a * dy - b * dx:g}L{x2:g} {y2:g}L{x2 - a * dx + b * dy:g} {y2 - a * dy + b * dx:g}",
            color, sw,
        )

    def text(self, x, y, s, size, color, weight=400, mono=False, anchor="start", face=None):
        face = face or self.face(weight, mono)
        run, adv = face.shape(s)
        k = size / face.upem
        x -= {"start": 0, "middle": 0.5, "end": 1}[anchor] * adv * k
        uses = []
        for gid, gx in run:
            gid_name = f"{face.key}-{gid}"
            if gid_name not in self.defs:
                self.defs[gid_name] = face.outline(gid)
            if self.defs[gid_name]:
                uses.append(f'<use href="#{gid_name}" x="{gx:g}"/>')
        self.body.append(f'<g fill="{color}" transform="translate({x:.2f} {y:g}) scale({k:.5f} {-k:.5f})">{"".join(uses)}</g>')
        return adv * k

    def wrap(self, s, size, width, weight=400, mono=False):
        face = self.face(weight, mono)
        lines = []
        for para in s.split("\n"):
            # 일본어는 글자마다, 나머지는 낱말마다 나눈다. 줄머리에 올 수 없는 부호는 앞 글자에 붙인다.
            words = kinsoku(para) if self.lang == "ja" and not mono else [w + " " for w in para.split(" ")]
            line = ""
            for w in words:
                if line and face.width((line + w).rstrip(), size) > width:
                    lines.append(line.rstrip())
                    line = ""
                line += w
            lines.append(line.rstrip())
        for line in lines:
            if face.width(line, size) > width + 0.5:
                problem(f"[{self.lang}] 칸({width:g})을 넘친다: {line!r}")
        return lines

    def block(self, x, y, s, size, width, color, weight=400, max_lines=3, lead=1.42, anchor="start"):
        """여러 줄 글. y 는 첫 줄의 기준선이고, 마지막 기준선을 돌려준다."""
        lines = self.wrap(s, size, width, weight)
        if len(lines) > max_lines:
            problem(f"[{self.lang}] {max_lines}줄을 넘친다: {lines}")
        for i, line in enumerate(lines):
            self.text(x, y + i * size * lead, line, size, color, weight, anchor=anchor)
        return y + (len(lines) - 1) * size * lead

    def save(self, name):
        defs = "".join(f'<path id="{k}" d="{d}"/>' for k, d in self.defs.items() if d)
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" role="img">'
            f"<title>{self.title}</title>\n<defs>{defs}</defs>\n" + "\n".join(self.body) + "\n</svg>\n"
        )
        (OUT / name).write_text(svg, encoding="utf-8", newline="\n")
        print(f"{name}  {len(svg) // 1024} KiB")


NO_START = set("、。，．・：；？！）」』】〉》ーぁぃぅぇぉっゃゅょァィゥェォッャュョ々")
NO_END = set("（「『【〈《")


def kinsoku(s):
    units, i = [], 0
    while i < len(s):
        j = i + 1
        if s[i].isascii() and not s[i].isspace():  # 영문 낱말과 명령은 자르지 않는다
            while j < len(s) and s[j].isascii() and not s[j].isspace():
                j += 1
        unit = s[i:j]
        if units and (unit[0] in NO_START or units[-1][-1] in NO_END):
            units[-1] += unit
        else:
            units.append(unit)
        i = j
    return units


def mark(g, x, y, s, fg, bg):
    """표지 — 똑같은 막대 둘. 승인한 것과 실행되는 것이 같다."""
    g.rect(x, y, s, s, fill=bg, r=round(s * 0.24))
    bar, w = s * 0.13, s * 0.52
    for dy in (0.31, 0.56):
        g.rect(x + (s - w) / 2, y + s * dy, w, bar, fill=fg, r=round(bar / 2, 1))


# ── 배너 ──────────────────────────────────────────────────────────────────────

HERO = {
    "en": dict(
        lead="Let an AI model run commands over SSH,\nwithout letting it change what runs.",
        sub="Allowlist policy, human approval and a hash-chained audit log for MCP clients.",
        rows=("Policy checks", "Audit records", "SSH executes"),
        cap="One command, frozen once. Every step sees the same bytes.",
    ),
    "ko": dict(
        lead="AI에게 SSH 명령 실행을 맡기되,\n실행되는 내용은 바꿀 수 없게.",
        sub="MCP 클라이언트를 위한 허용 목록 정책과 사람의 승인,\n해시로 이어진 감사 기록.",
        rows=("정책이 검사", "감사에 기록", "SSH로 실행"),
        cap="명령은 한 번만 만들고, 모든 단계가 같은 바이트를 봅니다.",
    ),
    "ja": dict(
        lead="AIにSSHコマンドの実行を任せても、\n実行される内容は変えさせない。",
        sub="MCPクライアント向けの許可リスト、人による承認、\nハッシュで連結した監査ログ。",
        rows=("ポリシー検査", "監査に記録", "SSHで実行"),
        cap="コマンドは一度だけ組み立て、全段階が同じバイト列を見ます。",
    ),
}
WIRE = "'df' '-h'"  # packages/core/src/wire/assemble.ts 가 argv ["df","-h"] 로 만드는 문자열 그대로


def hero(faces, lang, name, w=960, h=320, social=False):
    c, t = DARK, HERO[lang]
    g = Svg(faces, lang, w, h, c, "sentinel-ssh")
    k = w / 960
    top = (h - 320 * k) / 2
    X, Y = (lambda v: v * k), (lambda v: top + v * k)
    g.rect(0.5, 0.5, w - 1, h - 1, fill=c["panel"], stroke=None if social else c["line"], r=0 if social else 18)

    mark(g, X(44), Y(58), 44 * k, c["onaccent"], c["accent"])
    g.text(X(102), Y(93), "sentinel-ssh", 36 * k, c["text"], face=faces["en", 600])
    g.block(X(44), Y(156), t["lead"], 22.5 * k, 440 * k, c["text"], 500, max_lines=2, lead=1.4)
    g.block(X(44), Y(232), t["sub"], 15 * k, 420 * k, c["muted"], max_lines=2, lead=1.5)

    data = WIRE.encode()
    px, py, pw = 520, 56, 396
    g.rect(X(px), Y(py), pw * k, 208 * k, fill=c["card"], stroke=c["line"], r=round(12 * k))
    lab, cell = 122, (pw - 122 - 20) / len(data)
    g.text(X(px + 20), Y(py + 35), "df -h", 15 * k, c["text"], 500, mono=True)
    for j, b in enumerate(data):
        cx = px + lab + cell * (j + 0.5)
        g.text(X(cx), Y(py + 35), chr(b), 15 * k, c["muted"], 400, mono=True, anchor="middle")
    for i, row in enumerate(t["rows"]):
        cy, last = py + 56 + i * 41, i == 2
        g.text(X(px + 20), Y(cy + 19.5), row, 13.5 * k, c["text"] if last else c["muted"], 600 if last else 400)
        g.rect(X(px + lab), Y(cy), (cell * len(data)) * k, 29 * k, fill=c["accent"] if last else c["soft"], r=round(6 * k))
        for j, b in enumerate(data):
            cx = px + lab + cell * (j + 0.5)
            g.text(X(cx), Y(cy + 19.5), f"{b:02x}", 14 * k, c["onaccent"] if last else c["accent"], 600 if last else 500, mono=True, anchor="middle")
    g.block(X(px + 20), Y(py + 190), t["cap"], 12.5 * k, (pw - 36) * k, c["muted"], max_lines=1)
    g.save(name)


# ── 구조 ──────────────────────────────────────────────────────────────────────

ARCH = {
    "en": dict(
        title="Where sentinel-ssh sits",
        model=("AI model", "Works in an MCP client such as Claude Code. It names a host and a command."),
        you=("You", "Approve or decline whatever the allowlist does not cover."),
        core="sentinel-ssh",
        steps=("Builds and freezes the command", "Checks it against your allowlist", "Asks you when no rule matches", "Logs the request, then runs it", "Labels the output untrusted"),
        host=("Your servers", "Reached only when the host key matches the one you registered."),
        mcp="MCP (stdio)", ask="Approval", ssh="SSH",
        local="On your machine", files=("Configuration", "Trusted host keys", "Audit log"),
    ),
    "ko": dict(
        title="sentinel-ssh의 자리",
        model=("AI 모델", "Claude Code 같은 MCP 클라이언트에서 동작하며, 호스트와 명령을 지정합니다."),
        you=("사용자", "허용 목록에 없는 요청을 승인하거나 거부합니다."),
        core="sentinel-ssh",
        steps=("명령을 한 번만 만들어 고정", "허용 목록과 대조", "규칙에 없으면 사용자에게 확인", "감사 기록을 남긴 뒤 실행", "출력을 신뢰 불가로 표시해 반환"),
        host=("서버", "호스트 키가 등록해 둔 것과 같을 때만 연결합니다."),
        mcp="MCP (stdio)", ask="승인", ssh="SSH",
        local="내 PC에 저장", files=("설정", "신뢰하는 호스트 키", "감사 기록"),
    ),
    "ja": dict(
        title="sentinel-sshの位置づけ",
        model=("AIモデル", "Claude Codeなどの\nMCPクライアントで動作し、\nホストとコマンドを指定。"),
        you=("利用者", "許可リストにない要求を\n承認または拒否します。"),
        core="sentinel-ssh",
        steps=("コマンドを組み立てて固定", "許可リストと照合", "規則になければ利用者に確認", "監査ログに記録してから実行", "出力を未信頼と示して返す"),
        host=("サーバー", "登録済みのホスト鍵と\n一致したときだけ\n接続します。"),
        mcp="MCP (stdio)", ask="承認", ssh="SSH",
        local="手元のPCに保存", files=("設定", "信頼するホスト鍵", "監査ログ"),
    ),
}


def architecture(faces, lang, theme):
    c, t = THEMES[theme], ARCH[lang]
    g = Svg(faces, lang, 960, 392, c, t["title"])
    g.rect(0.5, 0.5, 959, 391, fill=c["panel"], stroke=c["line"], r=16)
    top, bottom, bx, bw = 30, 318, 346, 284

    def side(x, mid, w, head, body):
        """내용만큼 높은 카드. mid 는 세로 가운데이고 화살표가 거기에 닿는다."""
        lines = len(g.wrap(body, 14, w - 36))
        h = 58 + lines * 20.3
        g.rect(x, mid - h / 2, w, h, fill=c["card"], stroke=c["line"])
        g.text(x + 18, mid - h / 2 + 32, head, 17.5, c["text"], 600)
        g.block(x + 18, mid - h / 2 + 58, body, 14, w - 36, c["muted"], max_lines=4, lead=1.45)

    ask, serve, give = top + 64, (top + bottom) / 2, bottom - 60
    side(28, ask, 222, *t["model"])
    side(28, give, 222, *t["you"])
    side(726, serve, 206, *t["host"])

    g.rect(bx, top, bw, bottom - top, fill=c["card"], stroke=c["accent"], sw=2, r=12)
    mark(g, bx + 20, top + 17, 26, c["onaccent"], c["accent"])
    g.text(bx + 56, top + 36.5, t["core"], 19, c["text"], face=faces["en", 600])
    for i, step in enumerate(t["steps"]):
        y = top + 58 + i * 43.5
        g.rect(bx + 20, y, bw - 40, 36, fill=c["soft"], r=7)
        g.text(bx + 34, y + 23, str(i + 1), 14, c["accent"], 600, mono=True)
        g.block(bx + 56, y + 23, step, 13.5, bw - 40 - 46, c["text"], max_lines=1)

    def link(y, label, x1, x2, both=False):
        mid = (x1 + x2) / 2
        g.arrow([(mid, y), (x2 - 5, y)], c["accent"], 2)
        g.arrow([(mid, y), (x1 + 5, y)], c["accent"], 2) if both else g.path(f"M{x1 + 5:g} {y:g}L{mid:g} {y:g}", c["accent"], 2)
        g.text(mid, y - 11, label, 13, c["muted"], 500, anchor="middle")

    link(ask, t["mcp"], 250, bx, both=True)
    link(give, t["ask"], 250, bx, both=True)
    link(serve, t["ssh"], bx + bw, 726, both=True)

    g.text(28, 358, t["local"], 13.5, c["muted"], 500)
    x = 28 + g.face(500).width(t["local"], 13.5) + 22
    for f in t["files"]:
        w = g.face(400).width(f, 13.5) + 28
        g.rect(x, 339, w, 29, stroke=c["line"], fill=c["card"], r=14)
        g.text(x + 14, 358, f, 13.5, c["text"])
        x += w + 10
    g.save(f"architecture-{lang}-{theme}.svg")


# ── 파이프라인 ────────────────────────────────────────────────────────────────

PIPE = {
    "en": dict(
        title="What happens to one command",
        bands=(
            ("Decide", (("resolve", "Look up the host in the frozen config"), ("assemble", "Quote and freeze the command"), ("policy", "Match it against the allowlist"), ("approve", "Ask a person\nif no rule matches"))),
            ("Seal", (("vet", "The only step that can\nmark it as checked"), ("epoch", "Confirm policy and hosts\nare unchanged"), ("audit.begin", "Write the entry. If that fails, stop"))),
            ("Run", (("execute", "Verify the host key, then run"), ("truncate", "Cap output while reading"), ("taint", "Tag where the output came from"), ("envelope", "Wrap it as untrusted"), ("audit.end", "Record how it ended"))),
        ),
        gate="Nothing is sent to the server above this line",
    ),
    "ko": dict(
        title="명령 하나가 거치는 과정",
        bands=(
            ("판정", (("resolve", "고정된 설정에서 호스트 조회"), ("assemble", "명령을 인용하고 고정"), ("policy", "허용 목록과 대조"), ("approve", "규칙에 없으면 사람에게 확인"))),
            ("봉인", (("vet", "검사를 마쳤다고 표시할 수 있는\n유일한 단계"), ("epoch", "정책과 호스트가 그대로인지 확인"), ("audit.begin", "기록을 남김. 실패하면 중단"))),
            ("실행", (("execute", "호스트 키를\n확인하고 실행"), ("truncate", "읽으면서\n출력량을 제한"), ("taint", "출력의 출처를 표시"), ("envelope", "신뢰할 수 없는\n출력으로 포장"), ("audit.end", "어떻게 끝났는지 기록"))),
        ),
        gate="이 선 위에서는 서버로 아무것도 보내지 않습니다",
    ),
    "ja": dict(
        title="1つのコマンドがたどる流れ",
        bands=(
            ("判定", (("resolve", "固定した設定から\nホストを取得"), ("assemble", "コマンドを引用符で\n囲んで固定"), ("policy", "許可リストと照合"), ("approve", "規則になければ\n人に確認"))),
            ("封印", (("vet", "検査済みの印を付けられる\n唯一の段階"), ("epoch", "ポリシーとホストが\n変わっていないか確認"), ("audit.begin", "記録を残す。失敗したら中止"))),
            ("実行", (("execute", "ホスト鍵を\n確認して実行"), ("truncate", "読み取り中に\n出力量を制限"), ("taint", "出力の出所を記録"), ("envelope", "信頼できない\n出力として包む"), ("audit.end", "終わり方を記録"))),
        ),
        gate="この線より上では、サーバーに何も送りません",
    ),
}


def pipeline(faces, lang, theme):
    c, t = THEMES[theme], PIPE[lang]
    g = Svg(faces, lang, 960, 414, c, t["title"])
    g.rect(0.5, 0.5, 959, 413, fill=c["panel"], stroke=c["line"], r=16)
    left, right, gap, ch = 128, 932, 24, 82
    tops = (28, 146, 304)
    n = 0
    for (label, cards), y in zip(t["bands"], tops):
        run = y == tops[2]
        g.text(28, y + ch / 2 + 6, label, 18, c["accent"] if run else c["text"], 600)
        w = (right - left - gap * (len(cards) - 1)) / len(cards)
        for i, (name, desc) in enumerate(cards):
            x = left + i * (w + gap)
            n += 1
            g.rect(x, y, w, ch, fill=c["soft"] if run else c["card"], stroke=c["accent"] if run else c["line"])
            g.text(x + 14, y + 27, name, 14.5, c["accent"], 600, mono=True)
            g.text(x + w - 12, y + 26, str(n), 12, c["muted"], 400, mono=True, anchor="end")
            g.block(x + 14, y + 50, desc, 13.2, w - 26, c["text"], max_lines=3, lead=1.36)
            if i:
                g.arrow([(x - gap + 4, y + ch / 2), (x - 4, y + ch / 2)], c["muted"], 1.6)
    # 줄 바꿈 — 앞 줄의 끝에서 다음 줄의 처음으로.
    for a, b in ((0, 1), (1, 2)):
        cards = len(t["bands"][a][1])
        w = (right - left - gap * (cards - 1)) / cards
        nxt = len(t["bands"][b][1])
        nw = (right - left - gap * (nxt - 1)) / nxt
        x1, x2, y1, y2 = right - w / 2, left + nw / 2, tops[a] + ch, tops[b]
        ym = y1 + 15 if a == 0 else y2 - 20
        g.arrow([(x1, y1 + 3), (x1, ym), (x2, ym), (x2, y2 - 4)], c["muted"], 1.6)
    gy = 258
    g.path(f"M28 {gy}L932 {gy}", c["accent"], 2, dash="2 7")
    tw = g.face(600).width(t["gate"], 14) + 32
    g.rect(480 - tw / 2, gy - 15, tw, 30, fill=c["accent"], r=15)
    g.text(480, gy + 5, t["gate"], 14, c["onaccent"], 600, anchor="middle")
    g.save(f"pipeline-{lang}-{theme}.svg")


# ── 승인 ──────────────────────────────────────────────────────────────────────

FLOW = {
    "en": dict(
        title="When a person is asked",
        q=(
            ("Does an allowlist rule match exactly?", "Setting cwd or env, a raw shell script, or a line break inside an argument always counts as no match."),
            ("Is a session window open for this host?", "Shell scripts, cwd, env, programs such as sh and sudo, and a command you declined never use the window."),
            ("Ask a person", "The request appears in the MCP client.\nThere are five minutes to answer."),
        ),
        yes="Yes", no="No",
        r=("Runs without asking", "Runs inside the window"),
        a=(("Approve once", "Runs this command only"), ("Approve the session", "Runs, and opens a five-minute window"), ("Decline or no answer", "Does not run")),
        note="Declining also closes any session window open on that host.",
    ),
    "ko": dict(
        title="사람에게 묻는 때",
        q=(
            ("허용 목록의 규칙과 정확히 맞는가?", "cwd나 env를 지정한 요청, 셸 스크립트, 줄바꿈이 든 인자는\n언제나 맞지 않는 것으로 봅니다."),
            ("이 호스트에 세션 창이 열려 있는가?", "셸 스크립트, cwd, env, sh나 sudo 같은 프로그램,\n거부했던 명령에는 세션 창을 쓰지 않습니다."),
            ("사람에게 확인", "MCP 클라이언트에 요청이 표시됩니다.\n5분 안에 답해야 합니다."),
        ),
        yes="예", no="아니요",
        r=("묻지 않고 실행", "세션 창 안에서 실행"),
        a=(("이번만 승인", "이 명령만 실행"), ("세션 승인", "실행하고 5분간 세션 창을 엶"), ("거부 또는 무응답", "실행하지 않음")),
        note="거부하면 그 호스트에 열려 있던 세션 창도 닫힙니다.",
    ),
    "ja": dict(
        title="人に確認するとき",
        q=(
            ("許可リストの規則と正確に一致するか", "cwdやenvの指定、シェルスクリプト、改行を含む引数は、\n常に一致しないものとして扱います。"),
            ("このホストのセッション枠は開いているか", "シェルスクリプト、cwd、env、shやsudoなどのプログラム、\n一度拒否したコマンドには使いません。"),
            ("人に確認", "MCPクライアントに要求が表示されます。\n5分以内に答える必要があります。"),
        ),
        yes="はい", no="いいえ",
        r=("確認せずに実行", "セッション枠の中で実行"),
        a=(("今回だけ承認", "このコマンドだけ実行"), ("セッションを承認", "実行し、5分間のセッション枠を開く"), ("拒否または無回答", "実行しない")),
        note="拒否すると、そのホストで開いているセッション枠も閉じます。",
    ),
}


def approval(faces, lang, theme):
    c, t = THEMES[theme], FLOW[lang]
    g = Svg(faces, lang, 960, 462, c, t["title"])
    g.rect(0.5, 0.5, 959, 461, fill=c["panel"], stroke=c["line"], r=16)
    qx, qw, rx, rw = 28, 500, 628, 304
    tops, qh = (28, 162, 296), 100

    def tick(x, y, color):
        g.path(f"M{x:g} {y:g}l4.5 4.5l8.5 -9", color, 2.4)

    def cross(x, y, color):
        g.path(f"M{x + 1:g} {y - 4.5:g}l9 9m0 -9l-9 9", color, 2.4)

    for i, ((head, body), y) in enumerate(zip(t["q"], tops)):
        ask = i == 2
        h = qh
        g.rect(qx, y, qw, h, fill=c["soft"] if ask else c["card"], stroke=c["accent"] if ask else c["line"], sw=2 if ask else 1.25)
        g.text(qx + 20, y + 33, str(i + 1), 16, c["accent"], 600, mono=True)
        g.text(qx + 44, y + 33, head, 17, c["text"], 600)
        if g.face(600).width(head, 17) > qw - 62:
            problem(f"[{lang}] 질문이 넘친다: {head}")
        g.block(qx + 44, y + 59, body, 13.8, qw - 66, c["muted"], max_lines=2, lead=1.45)
        if not ask:
            g.arrow([(qx + 60, y + h + 3), (qx + 60, tops[i + 1] - 4)], c["muted"])
            g.text(qx + 74, y + h + 22, t["no"], 13.5, c["muted"], 500)
            mid = y + h / 2
            g.arrow([(qx + qw + 5, mid), (rx - 5, mid)], c["accent"], 2)
            g.text((qx + qw + rx) / 2, mid - 10, t["yes"], 13.5, c["accent"], 600, anchor="middle")
            g.rect(rx, mid - 26, rw, 52, fill=c["card"], stroke=c["line"])
            tick(rx + 18, mid, c["accent"])
            g.text(rx + 44, mid + 5.5, t["r"][i], 15, c["text"], 600)
    rh, rg = 54, 7
    spine = (qx + qw + rx) / 2
    mid = tops[2] + qh / 2
    y0 = mid - (3 * rh + 2 * rg) / 2
    g.block(qx + 20, tops[2] + qh + 32, t["note"], 13.5, qw - 20, c["muted"], max_lines=1)
    for i, (head, body) in enumerate(t["a"]):
        y, stop = y0 + i * (rh + rg), i == 2
        cy = y + rh / 2
        g.rect(rx, y, rw, rh, fill=c["stopsoft"] if stop else c["card"], stroke=c["stop"] if stop else c["line"])
        (cross if stop else tick)(rx + 18, cy, c["stop"] if stop else c["accent"])
        g.text(rx + 44, y + 23, head, 14.5, c["stop"] if stop else c["text"], 600)
        if max(g.face(600).width(head, 14.5), g.face(400).width(body, 13)) > rw - 54:
            problem(f"[{lang}] 답이 넘친다: {head} / {body}")
        g.text(rx + 44, y + 42, body, 13, c["text"] if stop else c["muted"])
        g.arrow([(spine, mid), (spine, cy), (rx - 5, cy)], c["stop"] if stop else c["accent"], 2)
    g.path(f"M{qx + qw + 5:g} {mid:g}L{spine:g} {mid:g}", c["accent"], 2)
    g.save(f"approval-{lang}-{theme}.svg")


# ── 절차 띠 (SECURITY · CONTRIBUTING) ─────────────────────────────────────────

STRIPS = {
    "disclosure": {
        "en": ("How a report is handled", (("Report", "You file it privately on GitHub"), ("Acknowledge", "A maintainer confirms receipt"), ("Reproduce", "The behaviour is reproduced"), ("Fix", "It is fixed with a regression test"), ("Publish", "The advisory goes out with credit"))),
        "ko": ("신고를 처리하는 과정", (("신고", "GitHub에서\n비공개로 접수"), ("접수 확인", "관리자가 받았음을 알림"), ("재현", "신고한 동작을 직접 재현"), ("수정", "재발을 막는\n테스트와 함께 수정"), ("공개", "신고자를 밝혀\n권고문을 게시"))),
    },
    "contribution": {
        "en": ("How a change gets in", (("Discuss", "Open an issue first if it touches security"), ("Test", "Write a test and watch it fail"), ("Change", "Make the smallest change that passes"), ("Check", "Run npm run check"), ("Review", "Open a pull request. The owner merges it"))),
        "ko": ("변경이 반영되는 과정", (("논의", "보안에 닿으면\n이슈부터 등록"), ("테스트", "실패하는 테스트를\n먼저 작성"), ("수정", "통과하는 데 필요한 만큼만 변경"), ("검사", "npm run check 실행"), ("검토", "PR을 열면 소유자가 병합"))),
    },
}


def strip(faces, kind, lang, theme):
    c, (title, steps) = THEMES[theme], STRIPS[kind][lang]
    g = Svg(faces, lang, 960, 142, c, title)
    g.rect(0.5, 0.5, 959, 141, fill=c["panel"], stroke=c["line"], r=16)
    gap = 26
    w = (960 - 56 - gap * (len(steps) - 1)) / len(steps)
    for i, (head, body) in enumerate(steps):
        x, last = 28 + i * (w + gap), i == len(steps) - 1
        g.rect(x, 26, w, 90, fill=c["soft"] if last else c["card"], stroke=c["accent"] if last else c["line"])
        g.text(x + 14, 54, str(i + 1), 14, c["accent"], 600, mono=True)
        g.text(x + 31, 54, head, 15.5, c["text"], 600)
        g.block(x + 14, 79, body, 13.2, w - 26, c["muted"], max_lines=2, lead=1.38)
        if i:
            g.arrow([(x - gap + 5, 71), (x - 5, 71)], c["muted"], 1.7)
    g.save(f"{kind}-{lang}-{theme}.svg")


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    src = Path(sys.argv[1])
    faces = {k: Face(k, src / f, w) for k, (f, w) in FONTS.items()}
    for lang in LANGS:
        hero(faces, lang, f"banner-{lang}.svg")
        for theme in THEMES:
            architecture(faces, lang, theme)
            pipeline(faces, lang, theme)
            approval(faces, lang, theme)
    for kind in STRIPS:
        for lang in STRIPS[kind]:
            for theme in THEMES:
                strip(faces, kind, lang, theme)
    hero(faces, "en", "social-preview.svg", 1280, 640, social=True)
    if PROBLEMS:
        raise SystemExit("\n".join(PROBLEMS))


main()
