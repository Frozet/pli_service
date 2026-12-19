const config = JSON.parse(document.querySelector('#scheme-config').textContent);
const {scheme, width, height, maxWells, maxSpans, maxDefects, qualities, flows} = config;
const colors = new Map(qualities);
const board = document.querySelector('#scheme-board');
const field = document.querySelector('#scheme-field');
const controls = document.querySelector('#scheme-controls');
const menu = document.querySelector('#scheme-menu');
const defectList = document.querySelector('#scheme-defects');
const status = document.querySelector('#scheme-status');
const cancel = document.querySelector('#scheme-cancel');
const addDefect = document.querySelector('#scheme-add-defect');
const form = document.querySelector('#diagnostic-form');
const pipeType = form.elements.type;
const dataField = form.elements.scheme;
const base = svg('g');
const preview = svg('g', {'pointer-events': 'none'});
field.append(base, preview);

const nextId = Object.fromEntries(Object.entries(scheme).map(([key, items]) =>
    [key, Math.max(0, ...items.map(item => item.id)) + 1]));
let mode = null;
let drag = null;
let ignoreClick = false;
let menuOpener = null;

function svg(tag, attributes = {}) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
}

function html(tag, className = '', text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

function button(text, className, action) {
    const element = html('button', className, text);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
}

function well(id) {
    return scheme.wells.find(item => item.id === id);
}

function spanById(id) {
    return scheme.spans.find(item => item.id === id);
}

function spanName(span) {
    return `${well(span.start).name} → ${well(span.end).name}`;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(value, max));
}

function pointOf(event) {
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(field.getScreenCTM().inverse());
}

function radius(pixels) {
    return pixels / field.getScreenCTM().a;
}

function interpolate(a, b, ratio) {
    return {x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio};
}

function nearestWell(point, source) {
    let best = null;
    let distance = radius(19);
    for (const candidate of scheme.wells) {
        const measured = Math.hypot(candidate.x - point.x, candidate.y - point.y);
        if (candidate.id !== source && measured <= distance) {
            best = candidate;
            distance = measured;
        }
    }
    return best;
}

function nearestSpan(point) {
    let best = null;
    let distance = radius(16);
    for (const span of scheme.spans) {
        const a = well(span.start);
        const b = well(span.end);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const squared = dx * dx + dy * dy;
        const ratio = squared ? clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / squared, 0, 1) : 0;
        const projected = interpolate(a, b, ratio);
        const measured = Math.hypot(projected.x - point.x, projected.y - point.y);
        if (measured <= distance) {
            best = {span, ratio, point: projected};
            distance = measured;
        }
    }
    return best;
}

function metres(value) {
    return String(Math.round(value * 1000) / 1000);
}

function defectRatio(defect, span) {
    if (defect.distance === '' && Number.isInteger(defect.fraction)) return defect.fraction / 1e6;
    return Number(span.length) > 0 ? clamp(Number(defect.distance) / Number(span.length), 0, 1) : 0;
}

function sync() {
    const defects = scheme.defects.map(({description, ...geometry}) => geometry);
    dataField.value = JSON.stringify({...scheme, defects});
    form.elements.distance.value = metres(scheme.spans.reduce((sum, span) => sum + Number(span.length), 0));
}

function anchor(element, point, offsetX = 0, offsetY = 0) {
    element.style.left = `clamp(0px, calc(${point.x / width * 100}% + ${offsetX}px), 100%)`;
    element.style.top = `clamp(0px, calc(${point.y / height * 100}% + ${offsetY}px), 100%)`;
}

function addTarget(element, kind, id, label) {
    element.classList.add('scheme-target', `scheme-${kind}`);
    element.dataset.kind = kind;
    element.dataset.id = id;
    element.setAttribute('tabindex', '0');
    element.setAttribute('role', 'button');
    element.setAttribute('aria-label', label);
    base.append(element);
}

function drawGeometry() {
    base.replaceChildren();
    for (const span of scheme.spans) {
        const start = well(span.start);
        const end = well(span.end);
        const coordinates = {x1: start.x, y1: start.y, x2: end.x, y2: end.y};
        base.append(svg('line', {...coordinates, stroke: colors.get(span.slope) || '#808080',
            'stroke-width': 5, 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke',
            'pointer-events': 'none'}));
        addTarget(svg('line', {...coordinates, stroke: 'transparent', 'stroke-width': 17,
            'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke'}),
        'span', span.id, `Качество пролёта ${spanName(span)}`);
    }
    for (const item of scheme.wells) {
        addTarget(svg('circle', {cx: item.x, cy: item.y, r: 11,
            fill: '#1464c4', stroke: 'white', 'stroke-width': 2}), 'well', item.id, item.name);
    }
    scheme.defects.forEach((defect, index) => {
        const span = spanById(defect.span);
        if (!span) return;
        const {x, y} = interpolate(well(span.start), well(span.end), defectRatio(defect, span));
        addTarget(svg('circle', {cx: x, cy: y, r: 8, fill: '#dc2626', stroke: 'white', 'stroke-width': 2}),
            'defect', defect.id, `Проблема ${index + 1}`);
        const number = svg('text', {x: x + 10, y: y - 9, class: 'scheme-marker-label'});
        number.textContent = index + 1;
        base.append(number);
    });
}

function renderControls() {
    controls.replaceChildren();
    for (const item of scheme.wells) {
        const holder = html('div', 'scheme-control scheme-name');
        const name = html('input');
        name.type = 'text';
        name.maxLength = 255;
        name.value = item.name;
        name.readOnly = true;
        name.setAttribute('aria-label', `Название колодца ${item.name}`);
        name.addEventListener('focus', () => {
            name.readOnly = false;
            name.select();
        });
        name.addEventListener('input', () => {
            item.name = name.value;
            item.automatic = false;
            sync();
        });
        name.addEventListener('blur', () => {
            name.readOnly = true;
            name.setAttribute('aria-label', `Название колодца ${item.name}`);
            base.querySelector(`[data-kind="well"][data-id="${item.id}"]`).setAttribute('aria-label', item.name);
            for (const span of scheme.spans) {
                const flow = controls.querySelector(`[data-flow="${span.id}"]`);
                const length = controls.querySelector(`[data-length="${span.id}"]`);
                base.querySelector(`[data-kind="span"][data-id="${span.id}"]`)
                    .setAttribute('aria-label', `Качество пролёта ${spanName(span)}`);
                flow.setAttribute('aria-label', `Изменить течение, ${spanName(span)}`);
                length.setAttribute('aria-label', `Длина пролёта ${spanName(span)}, м`);
            }
            updateDefectLabels();
        });
        name.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                name.blur();
            }
        });
        holder.append(name);
        anchor(holder, item, 0, -21);
        controls.append(holder);
    }
    for (const span of scheme.spans) {
        const start = well(span.start);
        const end = well(span.end);
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const angle = Math.atan2(dy, dx) * 180 / Math.PI;
        const holder = html('div', 'scheme-control');
        const arrow = html('span', '', '➜');
        function setArrow() {
            arrow.style.transform = `rotate(${angle + (span.flow === flows[0] ? 180 : 0)}deg)`;
        }
        const flow = button('', 'scheme-arrow', () => {
            span.flow = span.flow === flows[1] ? flows[0] : flows[1];
            setArrow();
            sync();
        });
        flow.dataset.flow = span.id;
        flow.title = 'Изменить направление течения';
        flow.setAttribute('aria-label', `Изменить течение, ${spanName(span)}`);
        flow.append(arrow);
        setArrow();
        const length = metresInput(span.length, `Длина пролёта ${spanName(span)}, м`, .001);
        length.dataset.length = span.id;
        length.placeholder = 'Длина, м';
        length.addEventListener('input', () => {
            span.length = length.value;
            for (const defect of scheme.defects) {
                if (defect.span !== span.id) continue;
                if (defect.distance === '' && Number.isInteger(defect.fraction) && Number(span.length) > 0) {
                    defect.distance = metres(defect.fraction / 1e6 * Number(span.length));
                    delete defect.fraction;
                    defectList.querySelector(`[data-distance="${defect.id}"]`).value = defect.distance;
                }
                updateDistanceLimit(defect, defectList.querySelector(`[data-distance="${defect.id}"]`));
            }
            drawGeometry();
            sync();
        });
        holder.append(flow, length);
        const middle = interpolate(start, end, .5);
        // Keep the controls beside the span and leave the hit area free.
        anchor(holder, middle, Math.abs(dy) > Math.abs(dx) ? 61 : 0, Math.abs(dy) > Math.abs(dx) ? 0 : 25);
        controls.append(holder);
    }
}

function metresInput(value, label, min = 0) {
    const input = html('input');
    input.type = 'number';
    input.min = min;
    input.max = 1000000;
    input.step = '0.001';
    input.value = value;
    input.required = true;
    input.setAttribute('aria-label', label);
    return input;
}

function updateDistanceLimit(defect, input) {
    const span = spanById(defect.span);
    input.max = span?.length || 1000000;
}

function updateDefectLabels() {
    for (const defect of scheme.defects) {
        const caption = defectList.querySelector(`[data-caption="${defect.id}"]`);
        const span = spanById(defect.span);
        caption.textContent = span ? `${spanName(span)} · отсчёт от ${well(span.start).name}` : 'Выберите пролёт на схеме';
    }
}

function renderDefects() {
    defectList.replaceChildren();
    if (!scheme.defects.length) return;
    defectList.append(html('h3', 'h5 mt-3', 'Проблемы'));
    scheme.defects.forEach((defect, index) => {
        const item = html('fieldset', 'border rounded p-3 mb-2');
        item.append(html('legend', 'float-none w-auto h6 px-1 mb-0', `Проблема ${index + 1}`));
        const caption = html('p', 'small text-body-secondary mb-2');
        caption.dataset.caption = defect.id;
        const descriptionLabel = html('label', 'form-label d-block', 'Описание');
        const description = html('textarea', 'form-control');
        description.rows = 2;
        description.maxLength = 2000;
        description.required = true;
        description.name = `scheme_problem_${defect.id}`;
        description.value = defect.description;
        description.addEventListener('input', () => { defect.description = description.value; });
        descriptionLabel.append(description);

        const distanceLabel = html('label', 'form-label mb-0', 'Расстояние от начала пролёта, м');
        const distance = metresInput(defect.distance, 'Расстояние от начала пролёта, м');
        distance.className = 'form-control';
        distance.dataset.distance = defect.id;
        updateDistanceLimit(defect, distance);
        distance.addEventListener('input', () => {
            defect.distance = distance.value;
            delete defect.fraction;
            drawGeometry();
            sync();
        });
        distanceLabel.append(distance);
        const actions = html('div', 'd-flex flex-wrap gap-2 align-items-end');
        actions.append(distanceLabel,
            button(defect.span === null ? 'Разместить на схеме' : 'Переместить',
                'btn btn-outline-secondary', () => startDefect(defect)),
            button('Удалить', 'btn btn-outline-danger', () => removeDefect(defect.id)));
        item.append(caption, descriptionLabel, actions);
        defectList.append(item);
    });
    updateDefectLabels();
}

function render() {
    drawGeometry();
    renderControls();
    renderDefects();
    addDefect.disabled = !scheme.spans.length || scheme.defects.length >= maxDefects;
    sync();
}

function hideMenu(restoreFocus = false) {
    if (!menu.hidden && restoreFocus && menuOpener?.isConnected) menuOpener.focus();
    menu.hidden = true;
    menuOpener = null;
}

function openMenu(point, actions, opener) {
    menu.replaceChildren();
    menuOpener = opener;
    for (const [label, action, color, disabled] of actions) {
        const item = button(label, 'btn btn-sm btn-light', () => {
            hideMenu();
            action();
        });
        item.disabled = Boolean(disabled);
        if (color) {
            const swatch = html('span', 'scheme-swatch');
            swatch.style.backgroundColor = color;
            item.prepend(swatch);
        }
        menu.append(item);
    }
    menu.hidden = false;
    const rect = board.getBoundingClientRect();
    const screen = new DOMPoint(point.x, point.y).matrixTransform(field.getScreenCTM());
    menu.style.left = `${clamp(screen.x - rect.left + 8, 0, rect.width - menu.offsetWidth)}px`;
    menu.style.top = `${clamp(screen.y - rect.top + 8, 0, rect.height - menu.offsetHeight)}px`;
    menu.querySelector('button:not(:disabled)')?.focus({preventScroll: true});
}

function setMode(value, message = '') {
    mode = value;
    cancel.hidden = !mode;
    board.classList.toggle('scheme-placing', Boolean(mode));
    status.textContent = message;
    preview.replaceChildren();
}

function startDefect(defect = null) {
    if (!scheme.spans.length) {
        status.textContent = 'Сначала добавьте пролёт.';
        return;
    }
    hideMenu();
    setMode({kind: 'defect', defect}, 'Щёлкните по нужной точке пролёта. ПКМ или Esc отменяет размещение.');
    field.scrollIntoView({block: 'nearest'});
}

function removeDefect(id) {
    scheme.defects = scheme.defects.filter(defect => defect.id !== id);
    render();
}

function removeSpans(ids) {
    scheme.spans = scheme.spans.filter(span => !ids.has(span.id));
    scheme.defects = scheme.defects.filter(defect => !ids.has(defect.span));
}

function addWell(point) {
    if (scheme.wells.length >= maxWells) {
        status.textContent = `На схеме может быть до ${maxWells} колодцев.`;
        return;
    }
    const position = wellPosition(point);
    if (scheme.wells.some(item => Math.hypot(item.x - position.x, item.y - position.y) < radius(14))) {
        status.textContent = 'Выберите свободное место для колодца.';
        return;
    }
    const id = nextId.wells++;
    const type = pipeType.value || 'КК';
    const name = `${type}${id}`;
    scheme.wells.push({id, name, ...position, automatic: true});
    status.textContent = '';
    render();
}

function wellPosition(point) {
    const horizontal = radius(58);
    const vertical = radius(35);
    return {x: Math.round(clamp(point.x, horizontal, width - horizontal)),
        y: Math.round(clamp(point.y, vertical, height - vertical))};
}

function attachSpan(target) {
    if (!target) return;
    const source = mode.source;
    if (scheme.spans.some(span => (span.start === source && span.end === target.id) ||
        (span.end === source && span.start === target.id))) {
        status.textContent = 'Между этими колодцами уже есть пролёт.';
        return;
    }
    scheme.spans.push({id: nextId.spans++, start: source, end: target.id, length: '',
        slope: '', flow: flows[1]});
    setMode(null, 'Укажите длину и качество пролёта.');
    render();
}

function attachDefect(target) {
    if (!target) return;
    const {span, ratio} = target;
    const defect = mode.defect || {id: nextId.defects++, description: ''};
    defect.span = span.id;
    defect.distance = Number(span.length) > 0 ? metres(ratio * Number(span.length)) : '';
    if (defect.distance === '') defect.fraction = Math.round(ratio * 1e6);
    else delete defect.fraction;
    if (!mode.defect) scheme.defects.push(defect);
    setMode(null);
    render();
    defectList.querySelector(`[name="scheme_problem_${defect.id}"]`).focus({preventScroll: true});
}

function select(point, target) {
    if (mode?.kind === 'span') {
        attachSpan(nearestWell(point, mode.source));
    } else if (mode?.kind === 'defect') {
        attachDefect(nearestSpan(point));
    } else if (target?.dataset.kind) {
        menuFor(point, target);
    } else {
        addWell(point);
    }
}

function menuFor(point, target, secondary = false) {
    const id = Number(target.dataset.id);
    switch (target.dataset.kind) {
        case 'well':
            openMenu(point, [
                ['Удалить колодец', () => {
                    removeSpans(new Set(scheme.spans.filter(span => span.start === id || span.end === id)
                        .map(span => span.id)));
                    scheme.wells = scheme.wells.filter(item => item.id !== id);
                    render();
                }],
                ['Провести линию', () => setMode({kind: 'span', source: id},
                    'Выберите второй колодец. ПКМ или Esc отменяет линию.'), null,
                scheme.wells.length < 2 || scheme.spans.length >= maxSpans],
            ], target);
            break;
        case 'span': {
            const span = spanById(id);
            if (secondary) {
                openMenu(point, [['Удалить пролёт', () => {
                    removeSpans(new Set([id]));
                    render();
                }]], target);
            } else {
                openMenu(point, qualities.map(([slope, color]) => [
                    slope[0].toUpperCase() + slope.slice(1), () => {
                        span.slope = slope;
                        status.textContent = '';
                        render();
                    }, color,
                ]), target);
            }
            break;
        }
        case 'defect':
            if (secondary) removeDefect(id);
            else defectList.querySelector(`[name="scheme_problem_${id}"]`).focus({preventScroll: false});
            break;
    }
}

field.addEventListener('pointerdown', event => {
    if (event.button !== 0 || mode || !menu.hidden || event.target.dataset.kind !== 'well') return;
    const item = well(Number(event.target.dataset.id));
    const point = pointOf(event);
    drag = {item, pointer: event.pointerId, x: point.x, y: point.y,
        offsetX: item.x - point.x, offsetY: item.y - point.y, moved: false};
});

field.addEventListener('pointermove', event => {
    const point = pointOf(event);
    if (drag?.pointer === event.pointerId) {
        if (!drag.moved && Math.hypot(point.x - drag.x, point.y - drag.y) < radius(4)) return;
        if (!drag.moved) field.setPointerCapture(event.pointerId);
        drag.moved = true;
        const position = wellPosition({x: point.x + drag.offsetX, y: point.y + drag.offsetY});
        if (!scheme.wells.some(item => item !== drag.item &&
            Math.hypot(item.x - position.x, item.y - position.y) < radius(10))) {
            Object.assign(drag.item, position);
            drawGeometry();
            renderControls();
        }
    }
    if (mode?.kind === 'span') {
        const start = well(mode.source);
        const target = nearestWell(point, start.id);
        const end = target || point;
        preview.replaceChildren(svg('line', {x1: start.x, y1: start.y, x2: end.x, y2: end.y,
            stroke: '#1464c4', 'stroke-width': 3, 'stroke-dasharray': target ? 'none' : '8 5',
            'vector-effect': 'non-scaling-stroke'}));
        if (target) preview.append(svg('circle', {cx: end.x, cy: end.y, r: 16, fill: 'none',
            stroke: '#1464c4', 'stroke-width': 3}));
    } else if (mode?.kind === 'defect') {
        const target = nearestSpan(point);
        const spot = target?.point || point;
        preview.replaceChildren(svg('circle', {cx: spot.x, cy: spot.y, r: 9, fill: '#dc2626',
            opacity: target ? 1 : .55, stroke: 'white', 'stroke-width': 2}));
    }
});

function finishDrag(event) {
    if (drag?.pointer !== event.pointerId) return;
    if (drag.moved) {
        ignoreClick = event.type === 'pointerup';
        sync();
    }
    drag = null;
}

field.addEventListener('pointerup', finishDrag);
field.addEventListener('pointercancel', finishDrag);
field.addEventListener('pointerleave', () => {
    if (!drag?.moved) drag = null;
    preview.replaceChildren();
});
field.addEventListener('pointerdown', () => { ignoreClick = false; });
field.addEventListener('click', event => {
    if (ignoreClick) {
        ignoreClick = false;
        return;
    }
    if (!menu.hidden) {
        hideMenu();
        return;
    }
    select(pointOf(event), event.target);
});
field.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (mode) setMode(null);
    else if (event.target.dataset.kind) menuFor(pointOf(event), event.target, true);
    else hideMenu();
});

field.addEventListener('keydown', event => {
    const target = event.target;
    if (!['Enter', ' ', 'ContextMenu'].includes(event.key) || !target.dataset.kind) return;
    event.preventDefault();
    const box = target.getBBox();
    const point = {x: box.x + box.width / 2, y: box.y + box.height / 2};
    if (event.key === 'ContextMenu' && !mode) menuFor(point, target, true);
    else if (mode?.kind === 'span' && target.dataset.kind === 'well' && Number(target.dataset.id) !== mode.source) {
        attachSpan(well(Number(target.dataset.id)));
    } else select(point, target);
});
document.addEventListener('pointerdown', event => {
    if (!board.contains(event.target)) hideMenu();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        hideMenu(true);
        setMode(null);
    }
});
addDefect.addEventListener('click', () => startDefect());
cancel.addEventListener('click', () => setMode(null));
pipeType.addEventListener('change', () => {
    for (const item of scheme.wells) {
        if (item.automatic) item.name = `${pipeType.value || 'КК'}${item.id}`;
    }
    render();
});
form.addEventListener('submit', event => {
    if (!scheme.wells.length || scheme.spans.some(span => !colors.has(span.slope)) ||
        scheme.defects.some(defect => defect.span === null)) {
        event.preventDefault();
        status.textContent = !scheme.wells.length ? 'Добавьте колодец на схему.' :
            scheme.spans.some(span => !colors.has(span.slope)) ? 'Укажите качество каждого пролёта.' :
                'Разместите все проблемы на пролётах.';
        board.scrollIntoView({block: 'nearest'});
    }
    sync();
});
render();
document.querySelector('#diagnostic-save').disabled = false;
