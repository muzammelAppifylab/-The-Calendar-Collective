"""Makes src/server/holidays/data.json: the public holidays behind "Add public holidays" on the Availability screen.

Source: the `holidays` package (https://github.com/vacanza/holidays, MIT; its notice is in src/server/holidays/LICENSE.txt).
Run again for later years, with a newer package:
    python3 -m venv /tmp/h && /tmp/h/bin/pip install holidays && /tmp/h/bin/python scripts/make-holidays.py 2026 2032   (Python 3.11 or newer)

One entry a country: {"name", "days": [[holiday, [dates], [regions]?], ...]}; regions only when it isn't the whole country's.
"""
import json
import pathlib
import sys

import holidays

FIRST, LAST = int(sys.argv[1]), int(sys.argv[2])
YEARS = range(FIRST, LAST + 1)
OUT = pathlib.Path(__file__).resolve().parent.parent / "src/server/holidays/data.json"


def names_of(cls):
    """Region code -> its name, where the package has one."""
    names = {}
    for alias, code in getattr(cls, "subdivisions_aliases", {}).items():
        names.setdefault(code, alias)
    return names


def table(code, region=None):
    cls = getattr(holidays, code)
    language = "en_US" if "en_US" in getattr(cls, "supported_languages", ()) else None
    made = holidays.country_holidays(code, subdiv=region, years=YEARS, language=language)
    # "; " joins two holidays on one day.
    # Some countries list every Sunday.
    return {(day.isoformat(), name.strip()) for day, joined in made.items() for name in joined.split("; ") if name.strip() != "Sunday"}


out = {}
for code in sorted(holidays.list_supported_countries(include_aliases=False)):
    cls = getattr(holidays, code)
    if len(code) != 2:
        continue
    try:
        nation = table(code)
        regions = {}
        labels = names_of(cls)
        for region in cls.subdivisions:
            for key in table(code, region) - nation:
                regions.setdefault(key, []).append(labels.get(region, region))
    except Exception as error:  # a country the package can't make for these years
        print("left out", code, error)
        continue
    grouped = {}
    for (day, name) in nation:
        grouped.setdefault((name, ()), []).append(day)
    for (day, name), where in regions.items():
        # On a day the whole country has off already, a region's extra name adds nothing.
        if any(day == other for other, _ in nation):
            continue
        grouped.setdefault((name, tuple(sorted(where))), []).append(day)
    days = [[name, sorted(dates)] + ([list(where)] if where else []) for (name, where), dates in grouped.items()]
    days.sort(key=lambda d: (d[1][0], d[0]))
    if days:
        out[code] = days
OUT.write_text(json.dumps({"source": f"holidays {holidays.__version__}", "from": FIRST, "to": LAST, "countries": out}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
print(len(out), "countries", OUT.stat().st_size, "bytes")
