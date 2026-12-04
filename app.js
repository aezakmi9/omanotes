const notesContainer = document.getElementById("notesContainer");
const noteCount = document.getElementById("noteCount");
const clearDoneBtn = document.getElementById("clearDone");
const input = document.getElementById("i");
const searchInput = document.getElementById("search");
const filterGroup = document.getElementById("filter");

let api = null;
let lastCount = 0;
let allNotes = [];
let filterMode = localStorage.getItem("omanotes.filter") || "all";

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

// Put the text in `el`, wrapping each case-insensitive match of `query` in <mark>.
// Built from text nodes, so note content is never parsed as HTML.
function setHighlighted(el, text, query) {
    el.replaceChildren();
    if (!query) { el.textContent = text; return; }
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
}

function setFilter(mode) {
    filterMode = ["all", "open", "done"].includes(mode) ? mode : "all";
    localStorage.setItem("omanotes.filter", filterMode);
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
    const query = searchInput.value.trim().toLowerCase();
    // Pinned notes first; otherwise the saved order. (sort is stable)
    const ordered = [...allNotes].sort((a, b) => Boolean(b.pinned) - Boolean(a.pinned));
    // Dragging only makes sense when every note is on screen.
    const canDrag = filterMode === "all" && !query;
    const shown = ordered.filter((n) =>
        (filterMode === "all" || (filterMode === "done") === Boolean(n.done))
        && (!query || String(n["Content"]).toLowerCase().includes(query)));

    if (!shown.length) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = !allNotes.length
            ? "Nothing here yet. Write your first note below."
            : query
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
            renderNotes(await api.delete_note(note.id));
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
        setHighlighted(content, note["Content"], query);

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
    "--muted", "--accent", "--accent-strong", "--danger", "--on-accent"];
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
    root.setProperty("--bg", mix(bg, 62));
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

window.addEventListener("pywebviewready", async () => {
    api = window.pywebview.api;
    await syncTheme();
    await syncNotes();
    setInterval(() => { syncTheme(); syncNotes(); }, 2000);

    const addNote = async () => {
        const text = input.value.trim();
        if (!text) return;
        // Make sure the new note is visible.
        searchInput.value = "";
        if (filterMode === "done") setFilter("all");
        renderNotes(await api.add_note(text));
        input.value = "";
        input.focus();
    };

    document.getElementById("addNote").onclick = addNote;
    document.getElementById("closeBtn").onclick = () => api.close();
    clearDoneBtn.onclick = async () => renderNotes(await api.clear_done());

    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            addNote();
        }
    });
});
