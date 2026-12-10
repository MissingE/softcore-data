"""Soft Core 월드 데이터 만들기.

GitHub Actions(.github/workflows/publish.yml)가 저장소에 무언가 올라올 때마다 실행한다.
members.txt(한 줄에 한 명)를 읽어 월드가 받는 _site/stage.txt('m 닉네임' 줄)로 만든다.
첫 줄 머리말이 없는 응답(오류 페이지 등)은 월드가 무시하므로, 머리말은 월드(SC_Members.Head)와 같아야 한다.
같은 이름(영어 대소문자 무시)은 한 번만 남긴다.
"""
import os
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "_site"
HEAD = "# softcore-data stage 1"
MAX_NAMES = 300


def names():
    src = ROOT / "members.txt"
    if not src.exists():
        return []
    seen, out = set(), []
    for raw in src.read_text(encoding="utf-8-sig").splitlines():
        line = unicodedata.normalize("NFC", raw.replace("\t", " ")).strip()
        if not line or line.startswith("#"):
            continue
        line = line[:100]
        key = line.lower()
        if key in seen or len(out) >= MAX_NAMES:
            continue
        seen.add(key)
        out.append(line)
    return out


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    found = names()
    (OUT / "stage.txt").write_text(HEAD + "\n" + "".join("m " + n + "\n" for n in found), encoding="utf-8")
    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    (OUT / "index.html").write_text('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>softcore-data</title><p>Soft Core 월드 데이터</p>', encoding="utf-8")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write("### 무대 명단 " + str(len(found)) + "명\n\n" + "".join("- " + n + "\n" for n in found))
    print("stage.txt:", len(found), "names")


if __name__ == "__main__":
    main()
