import json
from decimal import Decimal
from math import ceil, sqrt

from diagnostic_data import FLOWS, MAX_DEFECTS, MAX_SPANS, SLOPES, Defect, FormError, Span, metres

WIDTH = 1200
HEIGHT = 720
MAX_WELLS = 250


def empty_scheme():
    return {"wells": [], "spans": [], "defects": []}


def read_scheme(form):
    """Read the topology and basic field types, including incomplete form drafts."""
    try:
        submitted = json.loads(form["scheme"])
        scheme = empty_scheme()
        for key, limit in (("wells", MAX_WELLS), ("spans", MAX_SPANS), ("defects", MAX_DEFECTS)):
            records = submitted[key]
            if not isinstance(records, list) or len(records) > limit:
                raise ValueError
            ids = set()
            for item in records:
                identifier = item["id"]
                if type(identifier) is not int or not 1 <= identifier <= 2_147_483_647 or identifier in ids:
                    raise ValueError
                ids.add(identifier)
                if key == "wells":
                    x, y = item["x"], item["y"]
                    if type(x) is not int or type(y) is not int or not (0 <= x <= WIDTH and 0 <= y <= HEIGHT):
                        raise ValueError
                    record = dict(id=identifier, x=x, y=y, name=draft_text(item["name"], 255),
                                  automatic=item.get("automatic") is True)
                elif key == "spans":
                    record = dict(id=identifier, start=item["start"], end=item["end"],
                                  length=draft_text(item["length"], 24), slope=draft_text(item["slope"], 40),
                                  flow=draft_text(item["flow"], 40))
                else:
                    description = form.get(f"scheme_problem_{identifier}", item.get("description", ""))
                    record = dict(id=identifier, span=item["span"], distance=draft_text(item["distance"], 24),
                                  description=draft_text(description, 2000))
                    fraction = item.get("fraction")
                    if type(fraction) is int and 0 <= fraction <= 1_000_000:
                        record["fraction"] = fraction
                scheme[key].append(record)
    except (KeyError, TypeError, ValueError, RecursionError, AttributeError) as error:
        raise FormError("Проверьте данные схемы диагностики.") from error

    well_ids = {well["id"] for well in scheme["wells"]}
    span_ids = {span["id"] for span in scheme["spans"]}
    for span in scheme["spans"]:
        if any(type(span[end]) is not int or span[end] not in well_ids for end in ("start", "end")):
            raise FormError("У пролёта должны быть два колодца на схеме.")
    for defect in scheme["defects"]:
        link = defect["span"]
        if link is not None and (type(link) is not int or link not in span_ids):
            raise FormError("У проблемы должен быть пролёт на схеме.")
    return scheme


def draft_text(value, limit):
    if not isinstance(value, str) or len(value) > limit or "\0" in value:
        raise ValueError
    value.encode("utf-8")
    return value


def parse_scheme(form):
    scheme = read_scheme(form)
    wells = {well["id"]: well for well in scheme["wells"]}
    if not wells:
        raise FormError("Добавьте хотя бы один колодец на схему.")
    for well in wells.values():
        well["name"] = well["name"].strip()
        if not well["name"]:
            raise FormError("Укажите название каждого колодца.")

    spans, lengths, connections = [], {}, set()
    for number, span in enumerate(scheme["spans"], start=1):
        start, end = span["start"], span["end"]
        edge = frozenset((start, end))
        if len(edge) != 2 or edge in connections:
            raise FormError("Соедините два разных колодца одним пролётом.")
        connections.add(edge)
        if span["flow"] not in FLOWS or span["slope"] not in SLOPES:
            raise FormError(f"Укажите качество и направление течения для пролёта {number}.")
        length = metres(span["length"], f"Длина пролёта {number}", Decimal("0.001"))
        span["length"] = format(length, "f")
        lengths[span["id"]] = length
        spans.append(Span(wells[start]["name"], span["flow"], span["slope"], length, wells[end]["name"]))

    distance = sum(lengths.values(), Decimal(0))
    if distance > 1_000_000:
        raise FormError("Суммарная длина пролётов должна быть не больше 1 000 000 м.")
    defects = []
    for number, defect in enumerate(scheme["defects"], start=1):
        if defect["span"] is None:
            raise FormError(f"Разместите проблему {number} на пролёте.")
        offset = metres(defect["distance"], f"Расстояние до проблемы {number}")
        description = defect["description"].strip()
        if not description:
            raise FormError(f"Добавьте описание проблемы {number}.")
        if offset > lengths[defect["span"]]:
            raise FormError(f"Проблема {number} находится за пределами пролёта.")
        defect.pop("fraction", None)
        defect.update(description=description, distance=format(offset, "f"))
        defects.append(Defect(description, offset))
    return scheme, spans, defects, distance


def legacy_scheme(pipe_type, spans, defects):
    """Give old linear records editable coordinates and convert cumulative distances."""
    scheme = empty_scheme()
    wells, connections = {}, set()

    def add_well(name):
        prefix = pipe_type or ""
        name = name if not prefix or name.startswith(prefix) else f"{prefix} {name}"
        identifier = len(scheme["wells"]) + 1
        scheme["wells"].append(dict(id=identifier, name=name, automatic=False))
        return identifier

    def well_id(name):
        if name not in wells:
            wells[name] = add_well(name)
        return wells[name]

    for index, span in enumerate(spans, start=1):
        start, end = well_id(span.first_well), well_id(span.last_well)
        if start == end or frozenset((start, end)) in connections:
            end = add_well(span.last_well)
        connections.add(frozenset((start, end)))
        scheme["spans"].append(dict(id=index, start=start, end=end, length=str(span.length),
                                    slope=span.slope, flow=span.flow))

    columns = max(2, ceil(sqrt(len(scheme["wells"]) * 2)))
    rows = max(1, ceil(len(scheme["wells"]) / columns))
    for index, well in enumerate(scheme["wells"]):
        y, x = divmod(index, columns)
        if y % 2:
            x = columns - x - 1
        well.update(x=round(120 + x * 960 / (columns - 1)),
                    y=round(160 + y * 400 / max(1, rows - 1)))

    for index, (description, distance) in enumerate(defects, start=1):
        travelled = Decimal(0)
        link = None
        offset = distance
        for span in scheme["spans"]:
            length = Decimal(span["length"])
            if travelled <= distance <= travelled + length:
                link, offset = span["id"], distance - travelled
                break
            travelled += length
        scheme["defects"].append(dict(id=index, span=link, distance=str(offset), description=description))
    return scheme


def scheme_summary(scheme):
    wells = {well["id"]: well["name"] for well in scheme["wells"]}
    spans = {span["id"]: span for span in scheme["spans"]}
    problems = []
    for defect in scheme["defects"]:
        span = spans[defect["span"]]
        problems.append(dict(description=defect["description"], distance=defect["distance"],
                             start=wells[span["start"]], end=wells[span["end"]]))
    return {"wells": list(wells.values()), "problems": problems}
