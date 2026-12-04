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
    const shown = allNotes.filter((n) =>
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
        card.className = "note" + (note.done ? " done" : "");
        card.title = "Click to toggle done · double-click to edit";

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

        meta.append(date, del);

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
        if (document.querySelector("textarea.edit")) return;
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
