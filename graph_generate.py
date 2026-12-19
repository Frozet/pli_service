from functools import lru_cache
from io import BytesIO
from threading import Lock

from matplotlib.figure import Figure
from matplotlib.lines import Line2D

from diagnostic_data import MAX_SPANS

STYLES = {
    "отличный": ("#009900", "Отличный пролёт"),
    "в норме": ("#AADD23", "Пролёт в норме"),
    "в горизонте": ("#FFD700", "Пролёт в горизонте"),
    "в контруклоне": ("#FF0033", "Пролёт в контруклоне"),
}
UNKNOWN = ("#808080", "Уклон не указан")
render_lock = Lock()


@lru_cache(maxsize=32)
def generate_diagnostic_plot(pipe_type, spans, defects, *, truncated=False):
    with render_lock:
        return render_plot(pipe_type, spans, defects, truncated)


def render_plot(pipe_type, spans, defects, truncated):
    figure = Figure(figsize=(4, min(12, max(4, len(spans) * 0.7))), dpi=100)
    ax = figure.subplots()
    figure.subplots_adjust(bottom=0.24, left=0.19, right=0.92)
    try:
        if not spans:
            ax.text(0.5, 0.5, "Нет данных о пролётах", ha="center", va="center", transform=ax.transAxes)
            ax.set_axis_off()
        else:
            draw_spans(ax, pipe_type, spans[:MAX_SPANS], defects)
            if truncated:
                ax.set_title("График показан частично", fontsize=9)
        with BytesIO() as output:
            figure.savefig(output, format="png")
            return output.getvalue()
    finally:
        figure.clear()


def draw_spans(ax, pipe_type, spans, defects):
    offset = 0.0
    legend = {}
    wells = []
    for span in spans:
        color, label = STYLES.get(span.slope, UNKNOWN)
        endpoint = offset + float(span.length)
        ax.plot([0, 0], [offset, endpoint], color=color, lw=4)
        if label not in legend:
            legend[label] = Line2D([0], [0], color=color, lw=4, label=label)
        if not wells or wells[-1] != (offset, span.first_well):
            wells.append((offset, span.first_well))
        wells.append((endpoint, span.last_well))
        offset = endpoint

    ax.scatter([0] * len(wells), [position for position, _ in wells], color="#3399FF", s=45, zorder=3)
    legend["Колодец"] = Line2D([], [], marker="o", color="#3399FF", linestyle="", label="Колодец")
    last_position = None
    for position, name in wells:
        left = position == last_position
        label = f"{pipe_type or ''} {name}".strip()
        if len(label) > 32:
            label = label[:31] + "…"
        ax.annotate(label, (0, position), xytext=(-7 if left else 7, 0),
                    textcoords="offset points", ha="right" if left else "left", va="center",
                    fontsize=8, parse_math=False)
        last_position = position
    marks = [float(distance) for distance in defects if distance <= offset]
    if marks:
        ax.scatter([0] * len(marks), marks, color="#FF9900", s=22, marker="s", zorder=4)
        legend["Дефект"] = Line2D([], [], marker="s", color="#FF9900", linestyle="", label="Дефект")
    pad = max(1, offset / 20)
    ax.set(ylim=(-pad, offset + pad), xlim=(-1, 1), ylabel="Расстояние (м)", xticks=[])
    ax.legend(handles=legend.values(), loc="upper center", bbox_to_anchor=(0.5, -0.03),
              fontsize=8, frameon=False)


def generate_scheme_plot(scheme):
    with render_lock:
        figure = Figure(figsize=(10, 6), dpi=150)
        try:
            draw_scheme(figure.subplots(), scheme)
            figure.subplots_adjust(left=.05, right=.95, top=.94, bottom=.14)
            with BytesIO() as output:
                figure.savefig(output, format="png")
                return output.getvalue()
        finally:
            figure.clear()


def draw_scheme(ax, scheme):
    wells = {well["id"]: well for well in scheme["wells"]}
    spans = {span["id"]: span for span in scheme["spans"]}
    blue, red = "#1464c4", "#dc2626"
    legend = {"Колодец": Line2D([], [], marker="o", color=blue, linestyle="", label="Колодец")}
    for span in spans.values():
        start, end = wells[span["start"]], wells[span["end"]]
        x, y = start["x"], start["y"]
        dx, dy = end["x"] - x, end["y"] - y
        color, label = STYLES.get(span["slope"], UNKNOWN)
        ax.plot([x, x + dx], [y, y + dy], color=color, lw=2.5)
        legend[label] = Line2D([], [], color=color, lw=2.5, label=label)
        middle = (x + dx / 2, y + dy / 2)
        direction = 1 if span["flow"] == "по течению" else -1
        length = max((dx ** 2 + dy ** 2) ** .5, 1)
        # Offset the arrow sideways so both the span and its direction are visible.
        arrow = (middle[0] + dy / length * 20, middle[1] - dx / length * 20)
        step = min(16 / length, .22) * direction
        ax.annotate("", (arrow[0] + dx * step, arrow[1] + dy * step),
                    (arrow[0] - dx * step, arrow[1] - dy * step),
                    arrowprops={"arrowstyle": "-|>", "color": blue, "lw": 1.5})
        ax.annotate(f'{span["length"]} м', middle, xytext=(0, -11), textcoords="offset points",
                    ha="center", va="top", fontsize=8, parse_math=False,
                    bbox={"facecolor": "white", "edgecolor": "none", "pad": 1, "alpha": .85})

    for well in wells.values():
        point = well["x"], well["y"]
        ax.scatter(*point, color=blue, s=35, zorder=3)
        label = well["name"]
        if len(label) > 40:
            label = label[:39] + "…"
        ax.annotate(label, point, xytext=(0, 7), textcoords="offset points",
                    ha="center", va="bottom", fontsize=8, parse_math=False,
                    bbox={"facecolor": "white", "edgecolor": "none", "pad": 1, "alpha": .85})

    for number, defect in enumerate(scheme["defects"], start=1):
        span = spans[defect["span"]]
        start, end = wells[span["start"]], wells[span["end"]]
        ratio = float(defect["distance"]) / float(span["length"])
        point = tuple(start[key] + (end[key] - start[key]) * ratio for key in ("x", "y"))
        ax.scatter(*point, color=red, s=28, zorder=4)
        ax.annotate(str(number), point, xytext=(4, 5), textcoords="offset points",
                    fontsize=8, fontweight="bold", color=red, zorder=5)
        legend["Проблема"] = Line2D([], [], marker="o", color=red, linestyle="", label="Проблема")

    ax.set_aspect("equal", adjustable="datalim")
    ax.invert_yaxis()
    # A minimum extent keeps a single well or a short branch readable.
    ax.update_datalim([(min(well["x"] for well in wells.values()) - 60,
                       min(well["y"] for well in wells.values()) - 45),
                     (max(well["x"] for well in wells.values()) + 60,
                      max(well["y"] for well in wells.values()) + 45)])
    ax.autoscale_view()
    ax.set_axis_off()
    ax.legend(handles=legend.values(), loc="upper center", bbox_to_anchor=(.5, -.02),
              fontsize=8, frameon=False, ncol=min(3, len(legend)))
