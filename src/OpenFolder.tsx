import { useState, type Ref, type ReactNode } from "react";
import { ArrowUpRight, Pencil, Search, X } from "lucide-react";
import type { Note } from "./types";
import "./folder.css";

interface Props {
  drawer: Ref<HTMLElement>;
  notes: Note[];
  search: string;
  saving: boolean;
  onSearch: (value: string) => void;
  onClose: () => void;
  onEdit: (note: Note) => void;
  onRestore: (note: Note) => void;
  preview: (note: Note) => ReactNode;
}

const date = new Intl.DateTimeFormat("zh-TW", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function OpenFolder({
  drawer,
  notes,
  search,
  saving,
  onSearch,
  onClose,
  onEdit,
  onRestore,
  preview,
}: Props) {
  const [selectedId, select] = useState<string>();
  const selected = notes.find((note) => note.id === selectedId) ?? notes[0];
  return (
    <>
      <button
        className="drawer-backdrop folder-backdrop"
        onClick={onClose}
        tabIndex={-1}
        aria-label="關閉收納清單"
      />
      <aside
        className="open-folder"
        ref={drawer}
        role="dialog"
        aria-modal="true"
        aria-label="文件夾"
      >
        <button
          className="folder-close"
          onClick={onClose}
          aria-label="關閉清單"
          title="闔上文件夾"
        >
          <X size={20} />
        </button>
        <section className="folder-cover">
          <div className="folder-index">
            <header>
              <h2>目錄</h2>
              <span aria-live="polite">{notes.length} 張紙條</span>
            </header>
            <div className="folder-search">
              <Search size={16} />
              <input
                type="text"
                aria-label="搜尋紙條"
                placeholder="搜尋紙條"
                autoFocus={window.matchMedia("(pointer:fine)").matches}
                value={search}
                onChange={(e) => onSearch(e.target.value)}
              />
              {search && (
                <button aria-label="清除搜尋" onClick={() => onSearch("")}>
                  <X size={16} />
                </button>
              )}
            </div>
            <div className="folder-entries">
              {notes.map((note) => (
                <button
                  className="folder-entry"
                  key={note.id}
                  aria-pressed={selected === note}
                  onClick={() => select(note.id)}
                >
                  <span className={`tone-${note.color}`} />
                  <span>
                    {note.content
                      .trim()
                      .replace(/^#{1,6}\s+/, "")
                      .split("\n", 1)[0] || "空白便條"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>
        <section className="folder-leaf">
          <div className="folder-tab">文件夾</div>
          {selected ? (
            <article
              key={selected.id}
              className={`folder-note tone-${selected.color}`}
            >
              <time dateTime={selected.updatedAt}>
                {date.format(new Date(selected.updatedAt))}
              </time>
              <div className="folder-reading">
                {selected.content.trim() ? preview(selected) : "空白便條"}
              </div>
              <footer>
                <button onClick={() => onEdit(selected)} disabled={saving}>
                  <Pencil size={15} />
                  編輯
                </button>
                <button
                  className="restore-button"
                  aria-label="取回紙條"
                  disabled={saving}
                  onClick={() => onRestore(selected)}
                >
                  <ArrowUpRight size={17} />
                  取回桌面
                </button>
              </footer>
            </article>
          ) : (
            <div className="folder-empty">
              {search ? "找不到符合的紙條" : "文件夾是空的"}
            </div>
          )}
        </section>
      </aside>
    </>
  );
}
