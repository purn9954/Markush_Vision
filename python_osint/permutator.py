"""Username permutation generator for OSINT identity discovery."""

from __future__ import annotations

import argparse
import re
from typing import List


def _clean(text: str) -> str:
    return re.sub(r"[^a-zA-Z0-9]", "", text).lower()


def generate_permutations(first: str, last: str = "", middle: str = "") -> List[str]:
    """Generate prioritized username candidates from first, last, and optional middle name."""
    f = _clean(first)
    l = _clean(last)
    m = _clean(middle) if middle else ""

    if not f and not l:
        return []
    if not l:
        return [f]
    if not f:
        return [l]

    fi, li = f[0], l[0]
    mi = m[0] if m else ""
    fc, lc = f.capitalize(), l.capitalize()
    fu, lu = f.upper(), l.upper()

    candidates = [
        # Lowercase unspaced & separators
        f"{f}{l}",
        f"{f}.{l}",
        f"{f}_{l}",
        f"{f}-{l}",
        # PascalCase / TitleCase & spaced combos
        f"{fc}{lc}",
        f"{fc}.{lc}",
        f"{fc}_{lc}",
        f"{fc}-{lc}",
        f"{f} {l}",
        f"{fc} {lc}",
        # UPPERCASE
        f"{fu}{lu}",
        # Inverted
        f"{l}{f}",
        f"{lc}{fc}",
        f"{l}.{f}",
        f"{l}_{f}",
        f"{l}-{f}",
        # Initials
        f"{fi}{l}",
        f"{fi}.{l}",
        f"{fi}_{l}",
        f"{fi}-{l}",
        f"{fi.upper()}.{lc}",
        f"{f}{li}",
        f"{fc}{li.upper()}",
        f"{f}.{li}",
        f"{f}_{li}",
        f"{f}-{li}",
        f"{l}{fi}",
        f"{l}.{fi}",
        f"{l}_{fi}",
        f"{li}{f}",
        f"{li}.{f}",
        f"{li}_{f}",
        f,
        fc,
        l,
    ]

    if m:
        candidates.extend(
            [
                f"{f}{m}{l}",
                f"{f}.{m}.{l}",
                f"{f}_{m}_{l}",
                f"{f}{mi}{l}",
                f"{f}.{mi}.{l}",
                f"{f}_{mi}_{l}",
                f"{fi}{mi}{l}",
                f"{fi}.{mi}.{l}",
                f"{fi}_{mi}_{l}",
            ]
        )

    seen = set()
    result: List[str] = []
    for c in candidates:
        if c and c not in seen:
            seen.add(c)
            result.append(c)
    return result


def generate_from_query(query: str, limit: int = 12) -> List[str]:
    """Parse a free-text name or handle into prioritized username candidates."""
    raw = query.strip()
    parts = [p for p in raw.split() if p]
    if not parts:
        return []
    if len(parts) == 1:
        c = _clean(parts[0])
        if not c:
            return []
        combos = [c, c.capitalize(), c.upper(), parts[0]]
        return list(dict.fromkeys(combos))[:limit]
    if len(parts) == 2:
        return generate_permutations(parts[0], parts[1])[:limit]
    return generate_permutations(parts[0], parts[-1], middle=" ".join(parts[1:-1]))[:limit]


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate OSINT candidate usernames from a person's name."
    )
    parser.add_argument("first", help="First name")
    parser.add_argument("last", nargs="?", default="", help="Last name")
    parser.add_argument("-m", "--middle", default="", help="Middle name")
    parser.add_argument("-o", "--output", help="Save usernames to a file (one per line)")
    parser.add_argument(
        "-c",
        "--clean-only",
        action="store_true",
        help="Only include alphanumeric usernames (no dots, underscores, or hyphens)",
    )

    args = parser.parse_args()
    permutations = generate_permutations(args.first, args.last, args.middle)
    if args.clean_only:
        permutations = [p for p in permutations if p.isalnum()]

    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            for p in permutations:
                f.write(p + "\n")
        print(f"[+] Successfully wrote {len(permutations)} permutations to '{args.output}'.")
    else:
        for p in permutations:
            print(p)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

