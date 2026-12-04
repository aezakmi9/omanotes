const notesContainer = document.getElementById("notesContainer");
const noteCount = document.getElementById("noteCount");
const clearDoneBtn = document.getElementById("clearDone");
const input = document.getElementById("i");
const searchInput = document.getElementById("search");
const filterGroup = document.getElementById("filter");

let api = null;
let lastCount = 0;
let allNotes = [];
// Saved through Python (see setFilter): there is no localStorage in the app window.
let filterMode = "all";
let activeTag = "";  // lowercase, without "#"; "" means no tag filter
const tagBar = document.getElementById("tagBar");

// "#word" at the start or after whitespace, so "C#" and "page#top" aren't tags.
const TAG_RE = /(?<=^|\s)#[\p{L}\p{N}_-]+/gu;

function tagsOf(text) {
    return [...new Set((String(text).match(TAG_RE) || []).map((t) => t.slice(1).toLowerCase()))];
}

// Same tag, same color: one of six theme palette colors, picked by a hash.
function tagColor(tag) {
    let h = 0;
    for (const ch of tag) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return `var(--tag-${h % 6})`;
}

function setActiveTag(tag) {
    activeTag = activeTag === tag ? "" : tag;
    drawNotes({ animate: false });
}

function makeTagChip(tag, label) {
    const chip = document.createElement("button");
    chip.className = "tag" + (tag === activeTag ? " active" : "");
    chip.style.setProperty("--tag-color", tagColor(tag));
    chip.textContent = label;
    chip.title = tag === activeTag ? "Show all notes" : `Show only #${tag}`;
    chip.addEventListener("click", (e) => { e.stopPropagation(); setActiveTag(tag); });
    chip.addEventListener("dblclick", (e) => e.stopPropagation());
    return chip;
}

// The row of every tag in use, with counts.
function drawTagBar() {
    const counts = new Map();
    for (const n of allNotes) for (const t of tagsOf(n["Content"])) counts.set(t, (counts.get(t) || 0) + 1);
    if (activeTag && !counts.has(activeTag)) activeTag = "";  // its last note is gone
    tagBar.replaceChildren(...[...counts].sort((a, b) => a[0].localeCompare(b[0]))
        .map(([t, c]) => makeTagChip(t, `#${t} ${c}`)));
    tagBar.hidden = counts.size === 0;
}

const TRASH_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
  <path d="M10 11v6"/><path d="M14 11v6"/></svg>`;

const PIN_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M12 17v5"/><path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76z"/>
  <path d="M8 6h8"/></svg>`;

const BELL_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`;

let dragging = false;

// "YYYY-MM-DDTHH:MM" in local time, the format main.py stores and
// <input type="datetime-local"> uses.
function toLocalIso(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// "15:30", "tomorrow 09:00" or "Dec 6, 09:00".
function formatReminder(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    const day = new Date(d); day.setHours(0, 0, 0, 0);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = Math.round((day - today) / 86400000);
    if (days === 0) return time;
    if (days === 1) return `tomorrow ${time}`;
    return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

// The row under a note for setting its reminder.
function makeReminderRow(note) {
    const row = document.createElement("div");
    row.className = "remind-row";
    // Clicks here must not toggle the note done.
    row.addEventListener("click", (e) => e.stopPropagation());
    row.addEventListener("dblclick", (e) => e.stopPropagation());

    const set = async (iso) => renderNotes(await api.set_reminder(note.id, iso));
    const input = document.createElement("input");
    input.type = "datetime-local";
    input.value = note.remind_at || "";
    input.addEventListener("change", () => { if (input.value) set(input.value); });

    const chip = (label, makeDate) => {
        const b = document.createElement("button");
        b.className = "chip";
        b.textContent = label;
        b.addEventListener("click", () => set(toLocalIso(makeDate())));
        return b;
    };
    const inHours = (h) => () => new Date(Date.now() + h * 3600000);
    const tomorrowAt9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; };

    row.append(input, chip("in 1 h", inHours(1)), chip("in 3 h", inHours(3)), chip("tomorrow 9:00", tomorrowAt9));
    if (note.remind_at) {
        const clear = document.createElement("button");
        clear.className = "chip clear";
        clear.textContent = "clear";
        clear.addEventListener("click", () => set(""));
        row.append(clear);
    }
    return row;
}

function formatDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleString(undefined, {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
}

function startEdit(note, content) {
    const editor = document.createElement("textarea");
    editor.className = "edit";
    editor.value = note["Content"];
    editor.rows = Math.min(6, note["Content"].split("\n").length + 1);
    content.replaceWith(editor);
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);

    let finished = false;
    const finish = async (save) => {
        if (finished) return;
        finished = true;
        const text = editor.value.trim();
        if (save && text && text !== note["Content"]) {
            renderNotes(await api.edit_note(note.id, text));
        } else {
            editor.replaceWith(content);
        }
    };

    editor.addEventListener("click", (e) => e.stopPropagation());
    editor.addEventListener("blur", () => finish(true));
    editor.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.preventDefault(); finish(false); }
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
    });
}

// --- Note text: a small markdown subset -----------------------------------
// Lines: "- [ ] task" / "- [x] task" checkboxes, "- item" / "* item" bullets.
// Inline: **bold**, `code`, http(s) links and #tags. Everything is built from
// DOM nodes (never innerHTML), so note text can't inject markup.
const CHECK_RE = /^(\s*)[-*] \[( |x|X)\] (.*)$/;
const BULLET_RE = /^(\s*)[-*] (.*)$/;
// code | bold | link | tag
const INLINE_RE = new RegExp(
    "`([^`\n]+)`|\\*\\*([^*\n]+)\\*\\*|(https?:\\/\\/[^\\s<>\"]+)|" + TAG_RE.source, "gu");

function setContent(el, note, query) {
    el.replaceChildren();
    const lines = String(note["Content"]).split("\n");
    lines.forEach((line, index) => {
        const row = document.createElement("span");
        row.className = "line";
        let m;
        if ((m = CHECK_RE.exec(line))) {
            row.classList.add("check");
            row.style.paddingLeft = `${m[1].length * 0.5}em`;
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = m[2] !== " ";
            box.addEventListener("click", async (e) => {
                e.stopPropagation();
                // Rewrite just this line's "[ ]" / "[x]" and save the note.
                const updated = [...lines];
                updated[index] = `${m[1]}- [${box.checked ? "x" : " "}] ${m[3]}`;
                renderNotes(await api.edit_note(note.id, updated.join("\n")));
            });
            box.addEventListener("dblclick", (e) => e.stopPropagation());
            const label = document.createElement("span");
            if (box.checked) label.className = "checked";
            appendInline(label, m[3], query);
            row.append(box, label);
        } else if ((m = BULLET_RE.exec(line))) {
            row.classList.add("bullet");
            row.style.paddingLeft = `${m[1].length * 0.5 + 1}em`;
            appendInline(row, m[2], query);
        } else {
            appendInline(row, line, query);
            if (!line) row.append("\u200b");  // keep empty lines' height
        }
        el.append(row);
    });
}

// Append `text` to `el`, turning inline markdown, links and tags into nodes.
function appendInline(el, text, query) {
    let i = 0;
    for (const m of text.matchAll(INLINE_RE)) {
        let token = m[0];
        if (m[3]) {
            // Leave trailing punctuation out of a link: "see https://x.org."
            token = token.replace(/[.,;:!?)\]'"]+$/, "");
            if (!token.match(/^https?:\/\/./)) continue;
        }
        if (m.index > i) el.append(highlighted(text.slice(i, m.index), query));
        if (m[1] !== undefined) {
            const code = document.createElement("code");
            code.append(highlighted(m[1], query));
            el.append(code);
        } else if (m[2] !== undefined) {
            const b = document.createElement("strong");
            b.append(highlighted(m[2], query));
            el.append(b);
        } else if (m[3]) {
            const a = document.createElement("a");
            a.href = token;
            a.title = `Open ${token}`;
            a.append(highlighted(token, query));
            // Open in the browser, not inside the widget's own webview.
            a.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                api.open_url(token);
            });
            a.addEventListener("dblclick", (e) => e.stopPropagation());
            el.append(a);
        } else {
            const chip = makeTagChip(token.slice(1).toLowerCase(), "");
            chip.classList.add("inline");
            chip.append(highlighted(token, query));
            el.append(chip);
        }
        i = m.index + token.length;
    }
    if (i < text.length) el.append(highlighted(text.slice(i), query));
}

// `text` as a fragment, wrapping each case-insensitive match of `query` in <mark>.
// Built from text nodes, so note content is never parsed as HTML.
function highlighted(text, query) {
    const el = document.createDocumentFragment();
    if (!query) { el.append(text); return el; }
    const lower = text.toLowerCase();
    let i = 0;
    for (let at = lower.indexOf(query); at !== -1; at = lower.indexOf(query, i)) {
        if (at > i) el.append(text.slice(i, at));
        const mark = document.createElement("mark");
        mark.textContent = text.slice(at, at + query.length);
        el.append(mark);
        i = at + query.length;
    }
    if (i < text.length) el.append(text.slice(i));
    return el;
}

// --- Undo for delete / clear done -------------------------------------------
const toast = document.getElementById("toast");
const toastText = document.getElementById("toastText");
const toastUndo = document.getElementById("toastUndo");
const UNDO_MS = 6000;
let undoItems = null;
let undoTimer = null;

// The notes about to be removed, with their positions in the saved order.
function snapshot(pick) {
    return allNotes
        .map((note, index) => ({ note: JSON.parse(JSON.stringify(note)), index }))
        .filter((it) => pick(it.note));
}

function offerUndo(items, message) {
    if (!items.length) return;
    undoItems = items;
    toastText.textContent = message;
    toast.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideToast, UNDO_MS);
}

function hideToast() {
    toast.hidden = true;
    undoItems = null;
}

async function undo() {
    if (!undoItems) return;
    const items = undoItems;
    hideToast();
    clearTimeout(undoTimer);
    renderNotes(await api.restore_notes(items));
}

document.addEventListener("keydown", (e) => {
    // Leave Ctrl+Z alone in text fields, where it undoes typing.
    if (e.target.closest("input, textarea")) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && undoItems) {
        e.preventDefault();
        undo();
    }
});

function setFilter(mode) {
    filterMode = ["all", "open", "done"].includes(mode) ? mode : "all";
    if (api) api.set_setting("filter", filterMode);
    for (const b of filterGroup.querySelectorAll("button")) {
        b.classList.toggle("active", b.dataset.filter === filterMode);
    }
}

// Store the latest notes from Python and redraw.
function renderNotes(notes) {
    allNotes = notes;
    const done = notes.filter((n) => n.done).length;
    noteCount.textContent = notes.length
        ? `${done}/${notes.length} done`
        : "";
    clearDoneBtn.hidden = done === 0;
    drawNotes();

    // Only jump to the bottom when a note was added.
    if (notes.length > lastCount) {
        notesContainer.scrollTop = notesContainer.scrollHeight;
    }
    lastCount = notes.length;
}

// Draw the notes that match the search box and the all/open/done switch.
// `animate: false` skips the card fade-in, so typing in search doesn't flicker.
function drawNotes({ animate = true } = {}) {
    notesContainer.classList.toggle("no-anim", !animate);
    notesContainer.replaceChildren();
    drawTagBar();
    const query = searchInput.value.trim().toLowerCase();
    // Pinned notes first; otherwise the saved order. (sort is stable)
    const ordered = [...allNotes].sort((a, b) => Boolean(b.pinned) - Boolean(a.pinned));
    // Dragging only makes sense when every note is on screen.
    const canDrag = filterMode === "all" && !query && !activeTag;
    const shown = ordered.filter((n) =>
        (filterMode === "all" || (filterMode === "done") === Boolean(n.done))
        && (!activeTag || tagsOf(n["Content"]).includes(activeTag))
        && (!query || String(n["Content"]).toLowerCase().includes(query)));

    if (!shown.length) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = !allNotes.length
            ? "Nothing here yet. Write your first note below."
            : query || activeTag
                ? "No notes match your search."
                : filterMode === "done" ? "No done notes yet." : "Nothing left to do.";
        notesContainer.append(empty);
        return;
    }

    for (const note of shown) {
        const card = document.createElement("article");
        card.className = "note" + (note.done ? " done" : "") + (note.pinned ? " pinned" : "");
        card.title = "Click to toggle done · double-click to edit";
        card.dataset.id = note.id;

        const meta = document.createElement("div");
        meta.className = "meta";

        const date = document.createElement("time");
        date.dateTime = note["date"];
        date.textContent = formatDate(note["date"]);

        const del = document.createElement("button");
        del.className = "trash";
        del.title = "Delete";
        del.innerHTML = TRASH_SVG;
        del.addEventListener("click", async (e) => {
            e.stopPropagation();
            card.classList.add("removing");
            await new Promise((r) => setTimeout(r, 150));
            const removed = snapshot((n) => n.id === note.id);
            renderNotes(await api.delete_note(note.id));
            offerUndo(removed, "Note deleted");
        });

        const pin = document.createElement("button");
        pin.className = "pin";
        pin.title = note.pinned ? "Unpin" : "Pin to top";
        pin.innerHTML = PIN_SVG;
        pin.addEventListener("click", async (e) => {
            e.stopPropagation();
            renderNotes(await api.pin_note(note.id));
        });

        const bell = document.createElement("button");
        bell.className = "bell" + (note.remind_at ? " set" : "");
        bell.title = "Reminder";
        bell.innerHTML = BELL_SVG;
        bell.addEventListener("click", (e) => {
            e.stopPropagation();
            const open = card.querySelector(".remind-row");
            if (open) open.remove();
            else {
                const row = makeReminderRow(note);
                card.append(row);
                row.scrollIntoView({ block: "nearest" });
            }
        });

        const left = document.createElement("div");
        left.className = "meta-left";
        if (canDrag) left.append(makeDragHandle(card));
        left.append(date);
        if (note.remind_at) {
            const badge = document.createElement("span");
            const overdue = !note.done && new Date(note.remind_at) <= new Date();
            badge.className = "reminder" + (overdue ? " overdue" : "");
            badge.title = overdue ? "Reminder is past" : "Reminder";
            badge.textContent = "⏰ " + formatReminder(note.remind_at);
            left.append(badge);
        }

        const actions = document.createElement("div");
        actions.className = "actions";
        actions.append(bell, pin, del);

        meta.append(left, actions);

        const content = document.createElement("p");
        setContent(content, note, query);

        // Delay single-click so a double-click (edit) doesn't also toggle.
        let clickTimer = null;
        card.addEventListener("click", () => {
            clearTimeout(clickTimer);
            clickTimer = setTimeout(async () => {
                renderNotes(await api.toggle_note(note.id));
            }, 200);
        });
        card.addEventListener("dblclick", () => {
            clearTimeout(clickTimer);
            if (card.querySelector("textarea.edit")) return;
            startEdit(note, content);
        });

        card.append(meta, content);
        notesContainer.append(card);
    }
}

// Drag a card by its handle to reorder. Pointer events instead of HTML5
// drag-and-drop, which is unreliable inside the WebKitGTK window. A card only
// moves among cards with the same pinned state.
function makeDragHandle(card) {
    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.title = "Drag to reorder";
    handle.textContent = "⋮⋮";
    handle.addEventListener("click", (e) => e.stopPropagation());
    handle.addEventListener("dblclick", (e) => e.stopPropagation());

    handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        try { handle.setPointerCapture(e.pointerId); } catch (_) { /* still works while over the handle */ }
        dragging = true;
        card.classList.add("dragging");
        const pinned = card.classList.contains("pinned");
        const startOrder = [...notesContainer.children].map((c) => c.dataset.id).join();

        const onMove = (ev) => {
            const peers = [...notesContainer.querySelectorAll(".note")]
                .filter((c) => c !== card && c.classList.contains("pinned") === pinned);
            // First peer whose middle is below the pointer: drop before it.
            const next = peers.find((c) => {
                const r = c.getBoundingClientRect();
                return ev.clientY < r.top + r.height / 2;
            });
            if (next) {
                if (card.nextElementSibling !== next) next.before(card);
            } else if (peers.length) {
                const last = peers[peers.length - 1];
                if (last.nextElementSibling !== card) last.after(card);
            }
            // Scroll when dragging near the top or bottom edge.
            const box = notesContainer.getBoundingClientRect();
            if (ev.clientY < box.top + 24) notesContainer.scrollTop -= 8;
            else if (ev.clientY > box.bottom - 24) notesContainer.scrollTop += 8;
        };
        const onUp = async () => {
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
            handle.removeEventListener("pointercancel", onUp);
            card.classList.remove("dragging");
            dragging = false;
            const ids = [...notesContainer.querySelectorAll(".note")].map((c) => c.dataset.id);
            if (ids.join() !== startOrder) {
                const top = notesContainer.scrollTop;
                renderNotes(await api.reorder_notes(ids));
                notesContainer.scrollTop = top;
            }
        };
        handle.addEventListener("pointermove", onMove);
        handle.addEventListener("pointerup", onUp);
        handle.addEventListener("pointercancel", onUp);
    });
    return handle;
}

setFilter(filterMode);
filterGroup.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-filter]");
    if (!b) return;
    setFilter(b.dataset.filter);
    drawNotes({ animate: false });
});
searchInput.addEventListener("input", () => drawNotes({ animate: false }));
searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchInput.value) {
        e.preventDefault();
        searchInput.value = "";
        drawNotes({ animate: false });
    }
});
document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
    }
});

// --- Omarchy theme -------------------------------------------------------
const THEME_VARS = ["--bg", "--surface", "--surface-hover", "--border", "--text",
    "--muted", "--accent", "--accent-strong", "--danger", "--on-accent", "--bg-solid",
    "--tag-0", "--tag-1", "--tag-2", "--tag-3", "--tag-4", "--tag-5"];
let themeVersion = null;

function applyTheme(theme) {
    const root = document.documentElement.style;
    const c = (theme && theme.colors) || {};
    const hex = (v) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null);
    const bg = hex(c.background);
    const fg = hex(c.foreground);
    const accent = hex(c.accent);

    if (!bg || !fg || !accent) {
        // No usable theme: fall back to the defaults in style.css.
        THEME_VARS.forEach((name) => root.removeProperty(name));
        return;
    }
    const mix = (color, pct, other = "transparent") =>
        `color-mix(in srgb, ${color} ${pct}%, ${other})`;
    root.setProperty("--bg-solid", bg);  // --bg is derived from it in style.css
    root.setProperty("--surface", mix(fg, 5));
    root.setProperty("--surface-hover", mix(fg, 9));
    root.setProperty("--border", mix(fg, 10));
    root.setProperty("--text", fg);
    // Not light_foreground: some themes make it as bright as the text, or brighter.
    root.setProperty("--muted", mix(fg, 60, bg));
    root.setProperty("--accent", accent);
    root.setProperty("--accent-strong", accent);
    root.setProperty("--danger", hex(c.red) || hex(c.urgent) || "#f87171");
    root.setProperty("--on-accent", bg);
    ["red", "yellow", "green", "cyan", "blue", "magenta"].forEach((name, i) => {
        const color = hex(c[name]);
        if (color) root.setProperty(`--tag-${i}`, color);
        else root.removeProperty(`--tag-${i}`);
    });
}

async function syncTheme() {
    try {
        const theme = await api.get_theme();
        const version = theme ? theme.version : null;
        if (version !== themeVersion) {
            themeVersion = version;
            applyTheme(theme);
        }
    } catch (e) {
        // Keep the current colors if the check fails.
    }
}

// Pick up notes added from outside the window (bar quick-add, `main.py --add`).
let notesVersion = null;

async function syncNotes() {
    try {
        const version = await api.notes_version();
        if (version === notesVersion) return;
        // Don't throw away a note that is being edited; retry on the next tick.
        if (dragging || document.querySelector("textarea.edit, .remind-row")) return;
        notesVersion = version;
        renderNotes(await api.show_notes());
    } catch (e) {
        // Try again on the next tick.
    }
}

// --- Settings panel: opacity and widget-only theme -------------------------
const settingsBtn = document.getElementById("settingsBtn");
const settingsPanel = document.getElementById("settingsPanel");
const opacityRange = document.getElementById("opacityRange");
const opacityValue = document.getElementById("opacityValue");
const opacityReset = document.getElementById("opacityReset");
const themeList = document.getElementById("themeList");
let pickedTheme = null;  // theme name, or null to follow Omarchy

// null = the default for the mode (62% window, 95% desktop widget; style.css).
function applyOpacity(value) {
    const root = document.documentElement.style;
    if (typeof value === "number") root.setProperty("--bg-alpha", `${Math.min(100, Math.max(30, value))}%`);
    else root.removeProperty("--bg-alpha");
    const shown = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--bg-alpha"), 10);
    opacityRange.value = shown;
    opacityValue.textContent = `${shown}%`;
    opacityReset.hidden = typeof value !== "number";
}

function makeSwatch(colors) {
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    for (const key of ["background", "foreground", "accent"]) {
        const part = document.createElement("i");
        const color = colors[key];
        if (typeof color === "string" && /^#[0-9a-f]{3,8}$/i.test(color)) part.style.background = color;
        swatch.append(part);
    }
    return swatch;
}

async function drawThemeList() {
    const themes = await api.list_themes();
    const item = (name, label, colors) => {
        const b = document.createElement("button");
        b.className = "theme" + (name === pickedTheme ? " active" : "");
        b.append(makeSwatch(colors), label);
        b.addEventListener("click", async () => {
            pickedTheme = name;
            await api.set_setting("theme", name);
            await syncTheme();
            drawThemeList();
        });
        return b;
    };
    themeList.replaceChildren(
        item(null, "Follow Omarchy", (await api.omarchy_colors()) || {}),
        ...themes.map((t) => item(t.name, t.name, t)));
}

function toggleSettings(open = settingsPanel.hidden) {
    settingsPanel.hidden = !open;
    settingsBtn.classList.toggle("active", open);
    if (open) {
        applyOpacity(lastOpacity);
        drawThemeList();
    }
}

let lastOpacity = null;
function setUpSettings() {
    settingsBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleSettings(); });
    settingsPanel.addEventListener("click", (e) => e.stopPropagation());
    // Close when clicking anywhere else, or with Esc.
    document.addEventListener("click", () => { if (!settingsPanel.hidden) toggleSettings(false); });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !settingsPanel.hidden) toggleSettings(false);
    });
    opacityRange.addEventListener("input", () => {
        lastOpacity = Number(opacityRange.value);
        applyOpacity(lastOpacity);
    });
    // Save once the slider is let go, not on every step.
    opacityRange.addEventListener("change", () => api.set_setting("opacity", lastOpacity));
    opacityReset.addEventListener("click", () => {
        lastOpacity = null;
        applyOpacity(null);
        api.set_setting("opacity", null);
    });
}

// --- Desktop-widget mode: below / above other windows ----------------------
const layerBtn = document.getElementById("layerBtn");
let layerMode = null;  // "bottom", "top", or null for a normal window

function showLayer(mode) {
    layerMode = mode;
    layerBtn.hidden = !mode;
    // Hyprland blurs what's behind a window, not behind a layer surface, so the
    // see-through background needs to be nearly solid in desktop-widget mode.
    document.documentElement.classList.toggle("layer-mode", Boolean(mode));
    if (!mode) return;
    layerBtn.textContent = mode === "bottom" ? "↑" : "↓";
    layerBtn.title = mode === "bottom"
        ? "Show above other windows"
        : "Hide below other windows, on the desktop";
}

// A layer surface can't be moved by the window manager, so the header drags
// it. clientX/Y are relative to the widget, which moves with the pointer: each
// step moves it by how far the pointer is from where the drag started.
function setUpLayerDrag() {
    const header = document.querySelector(".header");
    header.addEventListener("mousedown", (e) => {
        if (!layerMode || e.button !== 0 || e.target.closest("button")) return;
        e.preventDefault();
        const startX = e.clientX, startY = e.clientY;
        let latest = null, busy = false, moved = false;

        const step = async () => {
            if (busy || !latest) return;
            const dx = latest.clientX - startX, dy = latest.clientY - startY;
            latest = null;
            if (!dx && !dy) return;
            busy = true;
            moved = true;
            await api.move_by(dx, dy);
            busy = false;
            requestAnimationFrame(step);  // catch up with the newest position
        };
        const onMove = (ev) => { latest = ev; step(); };
        const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            if (moved) api.end_move();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    });
}

window.addEventListener("pywebviewready", async () => {
    api = window.pywebview.api;
    filterMode = (await api.get_setting("filter")) || "all";
    setFilter(filterMode);
    showLayer(await api.get_layer());
    setUpLayerDrag();
    const savedOpacity = await api.get_setting("opacity");
    lastOpacity = typeof savedOpacity === "number" ? savedOpacity : null;
    applyOpacity(lastOpacity);
    pickedTheme = (await api.get_setting("theme")) || null;
    setUpSettings();
    layerBtn.onclick = async () => showLayer(await api.toggle_layer());
    await syncTheme();
    await syncNotes();
    setInterval(async () => {
        syncTheme();
        syncNotes();
        if (layerMode) showLayer(await api.get_layer());
    }, 2000);

    const addNote = async () => {
        const text = input.value.trim();
        if (!text) return;
        // Make sure the new note is visible.
        searchInput.value = "";
        if (filterMode === "done") setFilter("all");
        if (activeTag && !tagsOf(text).includes(activeTag)) activeTag = "";
        renderNotes(await api.add_note(text));
        input.value = "";
        input.focus();
    };

    document.getElementById("addNote").onclick = addNote;
    document.getElementById("closeBtn").onclick = () => api.close();
    clearDoneBtn.onclick = async () => {
        const removed = snapshot((n) => n.done);
        renderNotes(await api.clear_done());
        offerUndo(removed, removed.length === 1 ? "1 done note cleared" : `${removed.length} done notes cleared`);
    };
    toastUndo.onclick = undo;

    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            addNote();
        }
    });
});
