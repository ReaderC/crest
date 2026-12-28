import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode, type RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import { content, springs } from "../../design/motion";
import { locale, t } from "../../i18n";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { isLinux, isMac, keyboardFocus } from "../../platform/native";
import { settings } from "../../settings/store";
import { ListBullets, ListChecks, ListNumbers, Plus, Trash, X } from "../../ui/iconset";
import { useToolText } from "../window/panel";
import { listEdit } from "./list";
import { lineStart, toHtml, toText, unmarked } from "./listHtml";
import {
  MAX_NOTES,
  TITLE_LIMIT,
  activeNote,
  isEmptyNote,
  notePreview,
  remainingBodyLimit,
  sortNotes,
  type NoteItem,
} from "./model";
import { noteActions, notes } from "./store";

/**
 * Several notes with titles, saved as you type. Ctrl + and Ctrl - change the size of the text.
 * Plain text by default, or with lists and checkboxes drawn where Settings -> Tools -> Note says so.
 */
export function NotesView() {
  const state = notes.use();
  const noteLists = settings.use((s) => s.noteLists === true);
  const [saved, flash] = useSaved();
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [focusTitleId, setFocusTitleId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLElement | null>(null);

  const ordered = useMemo(() => sortNotes(state.notes), [state.notes]);
  const current = useMemo(() => activeNote(state), [state]);
  const editorId = current?.id ?? draftId;
  const title = current?.title ?? "";
  const body = current?.body ?? "";
  const limit = useMemo(() => remainingBodyLimit(state, current?.id ?? null), [state, current?.id]);

  useEffect(() => {
    setConfirmDelete(false);
  }, [current?.id]);

  useEffect(() => {
    if (!confirmDelete) return;
    const id = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirmDelete]);

  useEffect(() => {
    if (!focusTitleId || editorId !== focusTitleId) return;
    titleRef.current?.focus();
    setFocusTitleId(null);
  }, [focusTitleId, editorId]);

  const handleCreate = () => {
    if (isLinux) keyboardFocus(true); // The notch's window takes no keyboard there until it is asked to (Notch.tsx).
    if (!current) {
      titleRef.current?.focus();
      return;
    }
    const id = noteActions.create();
    if (id) setFocusTitleId(id);
  };

  const handleRemove = (id: string) => {
    const removingLast = state.notes.length === 1 && state.notes[0].id === id;
    noteActions.remove(id);
    // An x pressed by keyboard goes with its row, and the caret goes back to the open note; a click left it where it was.
    if (id !== current?.id && document.activeElement !== titleRef.current) bodyRef.current?.focus();
    if (removingLast) {
      setConfirmDelete(false);
      setDraftId(crypto.randomUUID());
    }
  };

  const handleDeleteCurrent = () => {
    if (!current) return;
    if (isEmptyNote(current) || confirmDelete) {
      setConfirmDelete(false);
      handleRemove(current.id);
    } else {
      setConfirmDelete(true);
    }
  };

  const onBodyChange = (next: string) => {
    noteActions.setBody(editorId, next);
    flash();
  };

  const autoFocusBody = focusTitleId !== editorId;

  return (
    <div className="flex h-full gap-3 px-4 pt-1 pb-1">
      <HeaderActions>
        <HeaderButton label={t("Neue Notiz")} onClick={handleCreate} disabled={state.notes.length >= MAX_NOTES}>
          <Plus size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>

      <NoteSidebar
        items={ordered}
        activeId={current?.id ?? null}
        onSelect={(id) => {
          if (isLinux) keyboardFocus(true);
          noteActions.select(id);
          // Another note's field takes the caret as it mounts; the open one's is already there.
          bodyRef.current?.focus();
        }}
        onCreate={handleCreate}
        onRemove={handleRemove}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] bg-fill-1">
          <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-separator/60 px-3">
            <input
              ref={titleRef}
              value={title}
              maxLength={TITLE_LIMIT}
              dir="auto"
              placeholder={t("Titel")}
              aria-label={t("Titel")}
              onChange={(e) => {
                noteActions.setTitle(editorId, e.target.value);
                flash();
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  bodyRef.current?.focus();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-body font-medium text-label outline-none placeholder:font-normal placeholder:text-label-4"
            />
            {current && (
              <button
                type="button"
                // Neither Tab from the title nor a click brings the keyboard here: the next space typed would delete the note.
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                aria-label={confirmDelete ? t("Löschen?") : t("Notiz löschen")}
                title={confirmDelete ? t("Löschen?") : t("Notiz löschen")}
                // The second press of a double-click confirms nothing.
                onClick={(e) => e.detail < 2 && handleDeleteCurrent()}
                className={`pressable flex h-6 shrink-0 items-center justify-center rounded-full text-caption transition-colors duration-150 outline-none ${
                  confirmDelete
                    ? "border border-red/25 bg-red/15 px-2.5 font-medium text-red hover:bg-red/25 focus-visible:ring-1 focus-visible:ring-red/50"
                    : "w-6 text-label-4 hover:bg-fill-2 hover:text-label-2 focus-visible:ring-1 focus-visible:ring-label-3/50"
                }`}
              >
                {confirmDelete ? t("Löschen?") : <Trash size={13} weight="bold" />}
              </button>
            )}
          </div>
          {noteLists ? (
            <ListNote
              key={`list-${editorId}`}
              value={body}
              limit={limit}
              autoFocus={autoFocusBody}
              bodyRef={bodyRef}
              saved={saved}
              onChange={onBodyChange}
            />
          ) : (
            <PlainNote
              key={`plain-${editorId}`}
              value={body}
              limit={limit}
              autoFocus={autoFocusBody}
              bodyRef={bodyRef}
              saved={saved}
              onChange={onBodyChange}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Left column showing all saved notes with title, first-line preview, two-click delete, and "+ New note" footer. */
function NoteSidebar({
  items,
  activeId,
  onSelect,
  onCreate,
  onRemove,
}: {
  items: NoteItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRemove: (id: string) => void;
}) {
  return (
    <nav className="-ms-1 flex w-[150px] shrink-0 flex-col">
      <div className="flex-1 overflow-y-auto [scrollbar-width:none]">
        {items.length === 0 ? (
          <p className="px-2 py-1.5 text-caption text-label-4">{t("Keine Notizen")}</p>
        ) : (
          items.map((item) => (
            <NoteRow
              key={item.id}
              item={item}
              active={item.id === activeId}
              onSelect={() => onSelect(item.id)}
              onRemove={() => onRemove(item.id)}
            />
          ))
        )}
      </div>
      <button
        type="button"
        onClick={onCreate}
        disabled={items.length >= MAX_NOTES}
        className="pressable flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-footnote text-label-3 outline-none hover:text-label-2 focus-visible:ring-1 focus-visible:ring-label-3/50 disabled:opacity-30"
      >
        <Plus size={12} weight="bold" /> {t("Neue Notiz")}
      </button>
    </nav>
  );
}

function NoteRow({ item, active, onSelect, onRemove }: { item: NoteItem; active: boolean; onSelect: () => void; onRemove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const id = window.setTimeout(() => setConfirm(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirm]);

  const title = item.title.trim();
  const preview = notePreview(item);
  const empty = isEmptyNote(item);

  return (
    <motion.div layout="position" transition={springs.snappy} className="group relative">
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        className={`pressable relative flex w-full flex-col rounded-[8px] px-2 py-1.5 text-start outline-none focus-visible:ring-1 focus-visible:ring-label-3/50 ${
          active ? "text-label" : "text-label-3 hover:text-label-2"
        }`}
      >
        {active && <motion.span layoutId="active-note" className="absolute inset-0 rounded-[8px] bg-fill-2" transition={springs.snappy} />}
        {/* The room for the x is the row's, not the title's: that reads the other way round when the two languages do. */}
        <span className="relative w-full pe-5">
          <span dir="auto" className={`block truncate text-body font-medium ${title ? "" : "text-label-3"}`}>
            {title || t("Ohne Titel")}
          </span>
        </span>
        {preview && (
          <span dir="auto" className="relative w-full truncate text-caption text-label-3">
            {preview}
          </span>
        )}
      </button>
      <button
        type="button"
        // As on the open note's: a click leaves the caret in the note.
        onMouseDown={(e) => e.preventDefault()}
        aria-label={confirm ? t("Löschen?") : t("Notiz löschen")}
        onClick={(e) => {
          e.stopPropagation();
          if (e.detail > 1) return;
          if (empty || confirm) onRemove();
          else setConfirm(true);
        }}
        className={`pressable absolute top-1.5 end-1 flex h-[18px] items-center justify-center rounded-full text-caption transition-colors duration-150 outline-none ${
          confirm
            ? "bg-red px-1.5 font-medium text-black opacity-100 focus-visible:ring-1 focus-visible:ring-label"
            : "w-[18px] text-label-4 opacity-0 group-hover:opacity-100 hover:bg-fill-2 hover:text-label-2 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-label-3/50"
        }`}
      >
        {confirm ? t("Löschen?") : <X size={11} weight="bold" />}
      </button>
    </motion.div>
  );
}

/** "Saved", shown for a moment after each change. */
function useSaved(): [boolean, () => void] {
  const [saved, setSaved] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [
    saved,
    () => {
      setSaved(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaved(false), 1200);
    },
  ];
}

/** The line under the note: its words, the buttons of the note with lists, and "Saved". */
function Foot({ text, saved, children }: { text: string; saved: boolean; children?: ReactNode }) {
  // Segmenter, not a split on spaces: Japanese and Chinese have none.
  const words = useMemo(() => [...new Intl.Segmenter(locale(), { granularity: "word" }).segment(text)].filter((s) => s.isWordLike).length, [text]);
  return (
    <div className="flex h-7 shrink-0 items-center gap-3 border-t border-separator/40 px-3 text-caption text-label-3">
      <span className="tabular">{words} {words === 1 ? t("Wort") : t("Wörter")}</span>
      {children}
      <AnimatePresence>
        {saved && (
          <motion.span
            className="ms-auto"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: content.enter }}
            exit={{ opacity: 0, transition: { duration: 0.4 } }}
          >
            {t("Gespeichert")}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The note as a plain text field. Lines that start with "- " or "1. " continue and indent as lists (list.ts). */
function PlainNote({
  value,
  limit,
  autoFocus,
  bodyRef,
  saved,
  onChange,
}: {
  value: string;
  limit: number;
  autoFocus: boolean;
  bodyRef: RefObject<HTMLElement | null>;
  saved: boolean;
  onChange: (value: string) => void;
}) {
  const scale = useToolText("notes");
  const area = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    if (autoFocus) area.current?.focus();
  }, []);

  return (
    <>
      <textarea
        ref={(el) => {
          area.current = el;
          bodyRef.current = el;
        }}
        value={value}
        maxLength={limit}
        dir="auto"
        placeholder={t("Schnelle Notiz …")}
        onKeyDown={(e) => {
          // Enter during composition confirms the IME's candidate; it is not a new line.
          if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
          const field = e.currentTarget;
          const edit = listEdit(field.value, field.selectionStart, field.selectionEnd, e.key, e.shiftKey);
          if (!edit) return;
          e.preventDefault();
          // Past the limit the field would cut the end of what goes back in, so the text stays as it is.
          if (edit.insert && field.value.length - (edit.to - edit.from) + edit.insert.length > limit) return;
          field.setSelectionRange(edit.from, edit.to);
          // Through the field's own editing, which keeps Ctrl+Z and fires onChange. Setting the value would empty the undo history.
          if (!document.execCommand(edit.insert ? "insertText" : "delete", false, edit.insert)) {
            field.setRangeText(edit.insert, edit.from, edit.to);
            onChange(field.value);
          }
          field.setSelectionRange(edit.start, edit.end);
        }}
        onChange={(e) => onChange(e.target.value)}
        style={{ fontSize: `calc(var(--text-body) * ${scale})`, lineHeight: `calc(var(--text-body--line-height) * ${scale})` }}
        className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2 text-body text-label outline-none [scrollbar-width:none] placeholder:text-label-4"
      />
      <Foot text={value} saved={saved} />
    </>
  );
}

const exec = (command: string, value?: string) => document.execCommand(command, false, value);
/** The nearest element of that kind the caret is in. */
const inside = (selector: string) => {
  const at = getSelection()?.anchorNode;
  const el = at instanceof Element ? at : at?.parentElement;
  return el?.closest(selector) ?? null;
};

/**
 * The note with its lists drawn: bullets, numbers and checkboxes to tick, where the plain note has "- ", "1. " and "- [ ] ". What
 * is saved is the same plain text (listHtml.ts), so the note reads the same with the setting off, in the bar's preview and in a
 * backup. A marker and a space at the start of a line start a list, Tab and Shift+Tab indent an item, Enter on an empty item ends
 * the list. The field edits through the web view's own commands, which keeps Ctrl+Z.
 */
function ListNote({
  value,
  limit,
  autoFocus,
  bodyRef,
  saved,
  onChange,
}: {
  value: string;
  limit: number;
  autoFocus: boolean;
  bodyRef: RefObject<HTMLElement | null>;
  saved: boolean;
  onChange: (value: string) => void;
}) {
  const scale = useToolText("notes");
  /** The list the caret is in, by the command that makes it, for the pressed button. */
  const [on, setOn] = useState<string | null>(null);
  const field = useRef<HTMLDivElement>(null);
  const limitRef = useRef(limit);
  limitRef.current = limit;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const look = () => {
    const list = inside("ul, ol");
    setOn(!list || !field.current?.contains(list) ? null : list.tagName === "OL" ? "insertOrderedList" : list.hasAttribute("data-check") ? "check" : "insertUnorderedList");
  };
  /** The text the field was last filled with or last saved. */
  const held = useRef<string | null>(null);
  const save = () => {
    held.current = toText(field.current!.innerHTML);
    onChangeRef.current(held.current);
    look();
  };
  const run = (command: string) => {
    const list = inside("ul, ol");
    const checks = list?.matches("ul[data-check]") ? list : null;
    if (command === "check") {
      // Out of the checklist, or the list the caret is in (a new one where there is none) becomes one.
      if (checks || list?.tagName !== "UL") exec("insertUnorderedList");
      if (!checks) inside("ul")?.setAttribute("data-check", "");
    } else if (command === "insertUnorderedList" && checks) {
      checks.removeAttribute("data-check");
      checks.querySelectorAll(":scope > li[data-done]").forEach((li) => li.removeAttribute("data-done"));
    } else {
      exec(command);
    }
    // A change of attribute is no input to the field, so it does not save itself.
    save();
  };
  /** Ticks an item of a checklist, or takes its tick off. */
  const tick = (li: Element) => {
    li.toggleAttribute("data-done");
    save();
  };
  /** The selection onto the clipboard as the note's text, list markers included; false when nothing is selected. */
  const copy = (e: ClipboardEvent) => {
    const sel = getSelection();
    if (!sel?.rangeCount || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const from = range.commonAncestorContainer;
    const box = document.createElement("div");
    // Items picked out of one list come without it; its copy around them says which markers they take.
    const list = from instanceof HTMLUListElement || from instanceof HTMLOListElement ? box.appendChild(from.cloneNode(false)) : box;
    list.appendChild(range.cloneContents());
    e.preventDefault();
    e.clipboardData.setData("text/plain", toText(box.innerHTML));
    return true;
  };

  // Filled as the note opens, and again when another Crest window (the notch, a bar's panel) saved this note: the next key here
  // would write the old text over it.
  useLayoutEffect(() => {
    if (value === held.current) return;
    held.current = value;
    field.current!.innerHTML = toHtml(value);
  }, [value]);

  useLayoutEffect(() => {
    const el = field.current!;
    if (autoFocus) el.focus();
    const typed = (e: InputEvent) => {
      // Bold, italic and the like, which the web view offers on its own keys: the note is plain text.
      if (e.inputType.startsWith("format") && e.inputType !== "formatIndent" && e.inputType !== "formatOutdent") return e.preventDefault();
      // The field has no maxLength of its own.
      if (e.inputType.startsWith("insert") && el.innerText.length >= limitRef.current) return e.preventDefault();
      // The space after "-", "1." or "[]" at the start of a paragraph starts a list. Here and not on the key, so an IME's space counts too.
      const sel = getSelection();
      if (e.inputType !== "insertText" || e.data !== " " || !sel?.isCollapsed || inside("li")) return;
      const line = inside("div");
      const before = document.createRange();
      before.setStart(line && line !== el && el.contains(line) ? line : el, 0);
      before.setEnd(sel.anchorNode!, sel.anchorOffset);
      const command = lineStart(before.toString());
      if (!command) return;
      e.preventDefault();
      sel.setBaseAndExtent(before.startContainer, before.startOffset, before.endContainer, before.endOffset);
      exec("delete");
      run(command);
    };
    el.addEventListener("beforeinput", typed);
    return () => el.removeEventListener("beforeinput", typed);
  }, []);

  const mod = isMac ? "⌘" : "Ctrl+";
  const space = t("Leertaste");
  const tools: [command: string, label: string, hint: string, face: ReactNode][] = [
    ["insertUnorderedList", t("Aufzählung"), `- + ${space}`, <ListBullets size={14} />],
    ["insertOrderedList", t("Nummerierte Liste"), `1. + ${space}`, <ListNumbers size={14} />],
    ["check", t("Checkliste"), `[] + ${space} · ${mod}Enter ✓`, <ListChecks size={14} />],
  ];

  return (
    <>
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={(el) => {
            field.current = el;
            bodyRef.current = el;
          }}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline
          aria-label={t("Notiz")}
          dir="auto"
          spellCheck
          onInput={(e) => {
            // The item Enter starts in a checklist is a copy of the one before it, tick included.
            if ((e.nativeEvent as InputEvent).inputType === "insertParagraph") inside("li")?.removeAttribute("data-done");
            save();
          }}
          onKeyUp={look}
          onMouseUp={look}
          onMouseDown={(e) => {
            // A press on an item's box ticks it. The box is the item's own padding, so the press lands on the item, not its text.
            const li = e.target instanceof HTMLLIElement && e.target.parentElement?.matches("ul[data-check]") ? e.target : null;
            if (!li) return;
            const box = li.getBoundingClientRect();
            const rtl = getComputedStyle(li).direction === "rtl";
            if ((rtl ? box.right - e.clientX : e.clientX - box.left) > 22 * scale) return;
            e.preventDefault();
            tick(li);
          }}
          onKeyDown={(e) => {
            // Enter during composition belongs to the IME.
            if (e.nativeEvent.isComposing) return;
            const li = inside("li");
            // The box by keyboard.
            if (e.key === "Enter" && (isMac ? e.metaKey : e.ctrlKey) && li?.parentElement?.matches("ul[data-check]")) {
              e.preventDefault();
              return tick(li);
            }
            if (e.ctrlKey || e.altKey || e.metaKey || e.key !== "Tab" || !li) return;
            // Shift+Tab on an item that is not indented leaves the note, as it does on any line.
            if (e.shiftKey && !li.parentElement?.parentElement?.closest("ul, ol")) return;
            e.preventDefault();
            exec(e.shiftKey ? "outdent" : "indent");
            // The list the web view makes for an indented item is a plain one; in a checklist it is a checklist too.
            const list = inside("ul");
            if (list?.parentElement?.closest("ul, ol")?.hasAttribute("data-check")) list.setAttribute("data-check", "");
            save();
          }}
          onCopy={copy}
          onCut={(e) => copy(e) && exec("delete")}
          onPaste={(e) => {
            // As text: what a page or another app puts on the clipboard brings its own fonts, colours and pictures.
            e.preventDefault();
            const room = limitRef.current - e.currentTarget.innerText.length;
            if (room > 0) exec("insertText", e.clipboardData.getData("text/plain").slice(0, room));
          }}
          onDrop={(e) => e.preventDefault()}
          style={{ fontSize: `calc(var(--text-body) * ${scale})`, lineHeight: `calc(var(--text-body--line-height) * ${scale})` }}
          className="note-text min-w-0 flex-1 overflow-y-auto bg-transparent px-3 py-2 text-body break-words whitespace-pre-wrap text-label outline-none [scrollbar-width:none]"
        />
        {value === "" && (
          <span
            aria-hidden
            style={{ fontSize: `calc(var(--text-body) * ${scale})`, lineHeight: `calc(var(--text-body--line-height) * ${scale})` }}
            className="pointer-events-none absolute start-3 top-2 text-body text-label-4"
          >
            {t("Schnelle Notiz …")}
          </span>
        )}
      </div>
      <Foot text={unmarked(value)} saved={saved}>
        <span role="toolbar" aria-label={t("Listen und Checklisten")} className="flex items-center gap-0.5">
          {tools.map(([command, label, hint, face]) => (
            <button
              key={command}
              type="button"
              title={`${label} (${hint})`}
              aria-label={label}
              aria-pressed={on === command}
              // The press must not take the caret out of the note.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => run(command)}
              className={`grid h-4 w-5 place-items-center rounded-[5px] transition-colors duration-150 ${on === command ? "bg-fill-2 text-label" : "hover:text-label-2"}`}
            >
              {face}
            </button>
          ))}
        </span>
      </Foot>
    </>
  );
}
