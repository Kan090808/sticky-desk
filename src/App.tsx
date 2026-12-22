import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { OpenFolder } from "./OpenFolder";
import { createPortal } from "react-dom";
import { marked } from "marked";
import DOMPurify from "dompurify";
import {
  ArrowUpRight,
  Check,
  CheckCheck,
  CircleHelp,
  Eye,
  PenLine,
  Folder,
  GripHorizontal,
  HardDrive,
  LampDesk,
  LoaderCircle,
  Search,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import "./editor.css";
import { DeskScene, type DeskLighting } from "./desk";
import type {
  Board,
  DeskPose,
  Location,
  Note,
  NoteColor,
  Theme,
} from "./types";

type Container = Exclude<Location, "desk">;
type Notice = { text: string; error?: boolean };
const colors: { value: NoteColor; name: string }[] = [
  { value: "cream", name: "奶油黃" },
  { value: "sage", name: "鼠尾草綠" },
  { value: "rose", name: "乾燥玫瑰" },
  { value: "blue", name: "霧藍" },
];
const themes: { value: Theme; name: string; subtitle: string }[] = [
  { value: "oak", name: "暖暖原木", subtitle: "Warm oak" },
  { value: "walnut", name: "沉靜深木", subtitle: "Dark walnut" },
  { value: "ivory", name: "柔白桌面", subtitle: "Soft ivory" },
];
const collectionDateFormat = new Intl.DateTimeFormat("zh-TW", {
  month: "short",
  day: "numeric",
});

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: options?.body
      ? { "Content-Type": "application/json", ...options.headers }
      : options?.headers,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "無法完成操作，請稍後再試。");
  return data as T;
}

const Markdown = memo(function Markdown({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  const html = DOMPurify.sanitize(
    marked.parse(content, { async: false, breaks: true, gfm: true }) as string,
    {
      FORBID_TAGS: ["style", "iframe", "form"],
      FORBID_ATTR: ["style"],
    },
  );
  return (
    <div
      className={`markdown ${className}`}
      onClick={(event) => {
        const link = (event.target as Element).closest<HTMLAnchorElement>("a");
        if (link) {
          event.preventDefault();
          window.open(link.href, "_blank", "noopener,noreferrer");
        }
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

function Editor({
  note,
  onSave,
  onClose,
}: {
  note: Note | null;
  onSave: (content: string, color: NoteColor) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [content, setContent] = useState(note?.content ?? "");
  const [color, setColor] = useState<NoteColor>(note?.color ?? "cream");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const [preview, setPreview] = useState(false);
  const writing = useRef<HTMLTextAreaElement>(null);
  const backdropPress = useRef<number | null>(null);
  const dirty =
    content !== (note?.content ?? "") || color !== (note?.color ?? "cream");
  const close = () => {
    if (saving) return;
    if (dirty) setDiscard(true);
    else onClose();
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await onSave(content, color);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "儲存失敗，內容仍保留在編輯器中。",
      );
    } finally {
      setSaving(false);
    }
  };
  useEffect(() => {
    const sheet = dialog.current!;
    sheet.showModal();
    const source =
      note?.location === "desk"
        ? document.querySelector<HTMLElement>(
            `[data-note-id="${CSS.escape(note.id)}"]`,
          )
        : !note
          ? document.querySelector<HTMLElement>(".desk-object-create")
          : null;
    if (
      source &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const from = source.getBoundingClientRect();
      const to = sheet.getBoundingClientRect();
      const x = from.left + from.width / 2 - (to.left + to.width / 2);
      const y = from.top + from.height / 2 - (to.top + to.height / 2);
      sheet.animate(
        [
          {
            transform: `translate(${x}px, ${y}px) scale(${from.width / to.width}) rotate(${-(note?.rotation ?? 0)}deg)`,
          },
          { transform: "none" },
        ],
        { duration: 260, easing: "cubic-bezier(.2,.75,.2,1)" },
      );
    }
    return () => sheet.close();
  }, []);
  useEffect(() => {
    if (!preview && !discard) writing.current?.focus();
  }, [preview, discard]);
  return (
    <dialog
      ref={dialog}
      className={`held-paper tone-${color}`}
      aria-label={note ? "編輯便條紙" : "新增便條紙"}
      onPointerDown={(event) => {
        backdropPress.current =
          event.target === event.currentTarget ? event.pointerId : null;
      }}
      onPointerUp={(event) => {
        if (backdropPress.current !== event.pointerId) return;
        backdropPress.current = null;
        if (event.target === event.currentTarget) close();
      }}
      onPointerCancel={() => {
        backdropPress.current = null;
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (discard) setDiscard(false);
        else close();
      }}
      onKeyDown={(event) => {
        if (
          !discard &&
          !event.nativeEvent.isComposing &&
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter"
        ) {
          event.preventDefault();
          void save();
        }
      }}
    >
      <div className="held-paper-face" hidden={discard}>
        <div className="held-paper-strip">
          <div className="paper-colors" role="group" aria-label="便條紙顏色">
            {colors.map((item) => (
              <button
                key={item.value}
                className={`tone-button tone-${item.value}`}
                title={item.name}
                aria-label={item.name}
                aria-pressed={color === item.value}
                onClick={() => setColor(item.value)}
                disabled={saving}
              >
                {color === item.value && <Check size={15} />}
              </button>
            ))}
          </div>
          <button
            className="held-paper-toggle"
            aria-label="Markdown 預覽"
            aria-pressed={preview}
            onClick={() => setPreview(!preview)}
          >
            {preview ? <PenLine size={16} /> : <Eye size={16} />}
            {preview ? "編輯" : "MD 預覽"}
          </button>
          <button
            className="held-paper-close"
            onClick={close}
            aria-label="關閉編輯器"
            disabled={saving}
          >
            <X size={19} />
          </button>
        </div>
        <textarea
          ref={writing}
          hidden={preview}
          aria-label="便條紙內容"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          disabled={saving}
          autoFocus
          spellCheck={false}
        />
        {preview && (
          <div
            className="held-paper-preview"
            tabIndex={0}
            aria-label="排版後的便條紙"
          >
            <Markdown content={content} />
          </div>
        )}
        {error && (
          <p role="alert" className="held-paper-error">
            {error}
          </p>
        )}
        <button
          className="held-paper-save"
          title="⌘ / Ctrl + Enter"
          onClick={() => void save()}
          disabled={saving}
        >
          {saving ? (
            <LoaderCircle size={17} className="spin" />
          ) : (
            <Check size={17} />
          )}
          {saving ? "正在儲存" : note ? "儲存紙條" : "放到桌上"}
        </button>
      </div>
      {discard && (
        <div
          className="discard-confirm"
          role="alertdialog"
          aria-label="尚未儲存的變更"
        >
          <p>這張紙條還有未儲存的內容。</p>
          <div>
            <button
              className="text-button"
              autoFocus
              onClick={() => setDiscard(false)}
            >
              繼續編輯
            </button>
            <button className="danger-button" onClick={onClose}>
              放棄變更
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

export default function App() {
  const [board, setBoard] = useState<Board | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [sceneError, setSceneError] = useState("");
  const [sceneReady, setSceneReady] = useState(false);
  const [editor, setEditor] = useState<{ note: Note | null } | null>(null);
  const [container, setContainer] = useState<Container | null>(null);
  const [search, setSearch] = useState("");
  const [themeOpen, setThemeOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [lighting, setLighting] = useState<DeskLighting>({
    roomOn: true,
    lampOn: true,
  });
  const [saving, setSaving] = useState(0);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<Container | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const scene = useRef<DeskScene | null>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const editingRef = useRef(false);
  editingRef.current = !!editor;
  const pendingWrites = useRef(0);
  const mutationVersion = useRef(0);
  const busyNotes = useRef(new Set<string>());
  const noteElements = useRef(new Map<string, HTMLElement>());
  const suppressOpenUntil = useRef(0);
  const objectDragging = useRef(false);
  const poseWrites = useRef(Promise.resolve());
  const patchNoteRef = useRef<
    ((id: string, patch: Partial<Note>, rollback?: Note) => Promise<Note>) | null
  >(null);
  const rotationQueue = useRef(new Map<string, number>());
  const rotationSaving = useRef(new Set<string>());
  const gesture = useRef<{
    note: Note;
    pointerId: number;
    startX: number;
    startY: number;

    moved: boolean;
  } | null>(null);

  const openContainer = useCallback((location: Container) => {
    setContainer(location);
    setSearch("");
    setThemeOpen(false);
  }, []);
  const refresh = useCallback(async () => {
    const version = mutationVersion.current;
    try {
      const next = await request<Board>("/api/board");
      if (
        version === mutationVersion.current &&
        !pendingWrites.current &&
        !gesture.current &&
        !objectDragging.current &&
        !editingRef.current
      ) {
        setBoard(next);
      }
      setConnectionError("");
    } catch (err) {
      setConnectionError(
        err instanceof Error ? err.message : "無法連線至本機資料庫。",
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => {
      if (
        !document.hidden &&
        !pendingWrites.current &&
        !gesture.current &&
        !objectDragging.current &&
        !editingRef.current
      )
        void refresh();
    }, 2500);
    const focus = () => {
      if (!editingRef.current && !gesture.current && !objectDragging.current)
        void refresh();
    };
    window.addEventListener("focus", focus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", focus);
    };
  }, [refresh]);

  const savePoses = useCallback((poses: Record<string, DeskPose>) => {
    pendingWrites.current++;
    mutationVersion.current++;
    setSaving((n) => n + 1);
    poseWrites.current = poseWrites.current.then(async () => {
      try {
        const saved = await request<Record<string, DeskPose>>("/api/poses", {
          method: "PATCH",
          body: JSON.stringify(poses),
        });
        setBoard(
          (current) =>
            current && {
              ...current,
              settings: {
                ...current.settings,
                poses: { ...current.settings.poses, ...saved },
              },
            },
        );
        scene.current?.confirmPoses(saved, poses);
      } catch (err) {
        scene.current?.rollback(poses);
        setNotice({
          text: err instanceof Error ? err.message : "位置未儲存，已還原。",
          error: true,
        });
      } finally {
        pendingWrites.current--;
        setSaving((n) => n - 1);
      }
    });
  }, []);

  useEffect(() => {
    if (!host.current) return;
    try {
      scene.current = new DeskScene(host.current, {
        onOpenContainer: openContainer,
        onError: setSceneError,
        onCreateNote: () => {
          if (boardRef.current) setEditor({ note: null });
        },
        onPlaceBlank: async ({ x, y }) => {
          pendingWrites.current++;
          mutationVersion.current++;
          setSaving((n) => n + 1);
          try {
            const note = await request<Note>("/api/notes", {
              method: "POST",
              body: JSON.stringify({ content: "", color: "cream", x, y }),
            });
            mergeNote(note);
            return note.id;
          } catch (err) {
            setNotice({
              text: err instanceof Error ? err.message : "無法儲存空白紙條。",
              error: true,
            });
          } finally {
            pendingWrites.current--;
            setSaving((n) => n - 1);
          }
        },
        onToggleLamp: () =>
          setLighting((current) => ({ ...current, lampOn: !current.lampOn })),
        onRotateNote: (id, rotation) => {
          const current = boardRef.current?.notes.find((n) => n.id === id);
          if (!current) return;
          setBoard((value) =>
            value && {
              ...value,
              notes: value.notes.map((note) =>
                note.id === id ? { ...note, rotation } : note,
              ),
            },
          );
          rotationQueue.current.set(id, rotation);
          if (rotationSaving.current.has(id)) return;
          rotationSaving.current.add(id);
          void (async () => {
            while (rotationQueue.current.has(id)) {
              const next = rotationQueue.current.get(id)!;
              rotationQueue.current.delete(id);
              try {
                await patchNoteRef.current?.(id, { rotation: next }, current);
              } catch (err) {
                rotationQueue.current.delete(id);
                setNotice({
                  text:
                    err instanceof Error ? err.message : "紙條旋轉未儲存",
                  error: true,
                });
              }
            }
            rotationSaving.current.delete(id);
          })();
        },
        savePoses,
        onObjectDragChange: (dragging) => {
          objectDragging.current = dragging;
          if (dragging) mutationVersion.current++;
        },
      });
      setSceneReady(true);
    } catch (err) {
      setSceneError(
        err instanceof Error
          ? err.message
          : "無法啟動 3D 桌面，請確認瀏覽器已開啟硬體加速。",
      );
    }
    return () => {
      scene.current?.dispose();
      scene.current = null;
    };
  }, [openContainer, savePoses]);

  const deskNotes =
    board?.notes.filter((note) => note.location === "desk") ?? [];
  for (const note of deskNotes) {
    if (!noteElements.current.has(note.id)) {
      const element = document.createElement("div");
      element.dataset.noteId = note.id;
      element.style.pointerEvents = "auto";
      noteElements.current.set(note.id, element);
    }
  }
  useEffect(() => {
    if (!board || !sceneReady) return;
    scene.current?.sync(board, noteElements.current);
    scene.current?.setTheme(board.settings.theme);

    const active = new Set(
      board.notes
        .filter((note) => note.location === "desk")
        .map((note) => note.id),
    );
    for (const id of noteElements.current.keys())
      if (!active.has(id)) noteElements.current.delete(id);
  }, [board, sceneReady]);

  useEffect(() => {
    scene.current?.setForeground(
      editor?.note?.location === "desk" ? editor.note.id : null,
      container === "folder",
    );
  }, [editor, container, sceneReady]);

  useEffect(() => {
    if (sceneReady) scene.current?.setLighting(lighting);
  }, [lighting, sceneReady]);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !editingRef.current) {
        setContainer(null);
        setThemeOpen(false);
        setHelpOpen(false);
      }
      if (
        event.key.toLowerCase() === "n" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !editingRef.current &&
        !["INPUT", "TEXTAREA"].includes(
          (event.target as HTMLElement).tagName,
        ) &&
        boardRef.current
      ) {
        event.preventDefault();
        setEditor({ note: null });
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  useEffect(() => {
    if (!container) return;
    const previous = document.activeElement as HTMLElement | null;
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || editingRef.current || !drawer.current) return;
      const targets = drawer.current.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input",
      );
      const first = targets[0],
        last = targets[targets.length - 1];
      if (!first || !last) return;
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          !drawer.current.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !drawer.current.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", trapFocus);
    return () => {
      document.removeEventListener("keydown", trapFocus);
      if (previous?.isConnected) previous.focus();
    };
  }, [container]);

  const mergeNote = (note: Note) =>
    setBoard((current) =>
      current
        ? {
            ...current,
            notes: current.notes.some((item) => item.id === note.id)
              ? current.notes.map((item) => (item.id === note.id ? note : item))
              : [...current.notes, note],
          }
        : current,
    );
  const patchNote = async (
    id: string,
    patch: Partial<Note>,
    rollback?: Note,
  ) => {
    if (busyNotes.current.has(id))
      throw new Error("這張紙條還在儲存，請稍候。");
    busyNotes.current.add(id);
    pendingWrites.current++;
    mutationVersion.current++;
    setSaving((n) => n + 1);
    try {
      const next = await request<Note>(`/api/notes/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (patch.location) {
        setBoard((current) => {
          if (!current) return current;
          const poses = { ...current.settings.poses };
          delete poses[id];
          return { ...current, settings: { ...current.settings, poses } };
        });
      }
      mergeNote(next);
      return next;
    } catch (err) {
      if (rollback) mergeNote(rollback);
      throw err;
    } finally {
      busyNotes.current.delete(id);
      pendingWrites.current--;
      setSaving((n) => n - 1);
    }
  };
  patchNoteRef.current = patchNote;
  const moveNote = async (note: Note, location: Location) => {
    try {
      await patchNote(note.id, { location });
      setNotice({
        text:
          location === "desk"
            ? "紙條已取回桌面"
            : location === "folder"
              ? "已收進文件夾，隨時可以回來找"
              : "已放進垃圾桶，30 天內可以取回",
      });
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : "移動失敗",
        error: true,
      });
    }
  };
  const saveEditor = async (content: string, color: NoteColor) => {
    if (editor?.note) {
      await patchNote(editor.note.id, { content, color });
    } else {
      pendingWrites.current++;
      mutationVersion.current++;
      setSaving((n) => n + 1);
      try {
        mergeNote(
          await request<Note>("/api/notes", {
            method: "POST",
            body: JSON.stringify({ content, color }),
          }),
        );
      } finally {
        pendingWrites.current--;
        setSaving((n) => n - 1);
      }
    }
    setNotice({ text: "紙條已儲存於本機" });
  };
  const selectTheme = async (theme: Theme) => {
    if (!boardRef.current || pendingWrites.current) return;
    const previous = boardRef.current.settings.theme;
    pendingWrites.current++;
    mutationVersion.current++;
    setSaving((n) => n + 1);
    setBoard(
      (current) =>
        current && { ...current, settings: { ...current.settings, theme } },
    );
    setThemeOpen(false);
    try {
      await request("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ theme }),
      });
    } catch (err) {
      setBoard(
        (current) =>
          current && {
            ...current,
            settings: { ...current.settings, theme: previous },
          },
      );
      setNotice({
        text: err instanceof Error ? err.message : "桌面設定儲存失敗",
        error: true,
      });
    } finally {
      pendingWrites.current--;
      setSaving((n) => n - 1);
    }
  };

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, note: Note) => {
    if (
      event.button !== 0 ||
      busyNotes.current.has(note.id) ||
      (event.target as HTMLElement).closest("a, button, input")
    )
      return;
    if (
      gesture.current ||
      !scene.current?.grab(note.id, event.clientX, event.clientY)
    )
      return;
    event.currentTarget.setPointerCapture(event.pointerId);

    gesture.current = {
      note,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,

      moved: false,
    };
  };
  const drag = (event: ReactPointerEvent<HTMLElement>) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    if (
      !current.moved &&
      Math.hypot(
        event.clientX - current.startX,
        event.clientY - current.startY,
      ) < 5
    )
      return;
    if (!current.moved) {
      current.moved = true;
      setDraggingId(current.note.id);
    }
    scene.current?.dragPaper(current.note.id, event.clientX, event.clientY);
    const target =
      scene.current?.getDropTarget(event.clientX, event.clientY) ?? null;
    setDropTarget(target);
    scene.current?.setDropHighlight(target);
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>, cancel = false) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    gesture.current = null;
    setDraggingId(null);
    setDropTarget(null);
    scene.current?.setDropHighlight(null);
    scene.current?.releasePaper(cancel);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (!current.moved) return;
    suppressOpenUntil.current = Date.now() + 350;
    if (cancel) {
      mergeNote(current.note);
      return;
    }
    const target =
      scene.current?.getDropTarget(event.clientX, event.clientY) ?? null;
    if (!target) return;
    const patch: Partial<Note> = { location: target };
    setBoard(
      (value) =>
        value && {
          ...value,
          notes: value.notes.map((note) =>
            note.id === current.note.id ? { ...note, ...patch } : note,
          ),
        },
    );
    void patchNote(current.note.id, patch, current.note)
      .then(() => {
        if (target)
          setNotice({
            text:
              target === "folder"
                ? "已收進文件夾"
                : "已放進垃圾桶，30 天內可以取回",
          });
      })
      .catch((err) =>
        setNotice({
          text: err instanceof Error ? err.message : "儲存位置失敗",
          error: true,
        }),
      );
  };

  const collectionNotes =
    board?.notes.filter(
      (note) =>
        note.location === container &&
        note.content.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
    ) ?? [];
  const theme = board?.settings.theme ?? "oak";

  return (
    <div className={`app theme-${theme}`}>
      <main className="workspace" aria-label="工作桌">
        <div className="desk-frame">
          <div
            className="desk-host"
            ref={host}
            aria-label="固定俯視角的 3D 工作桌"
          />
          <div className="desk-toolbar" role="group" aria-label="工作桌工具">
            <div className="theme-picker">
              <button
                className="desk-tool"
                onClick={() => {
                  setThemeOpen(!themeOpen);
                  setHelpOpen(false);
                }}
                aria-expanded={themeOpen}
                disabled={!board}
                aria-label="更換桌面材質"
                title="更換桌面材質"
              >
                <span className={`material-swatch material-${theme}`} />
              </button>
              {themeOpen && (
                <div className="theme-menu" role="group" aria-label="桌面材質">
                  <span className="popover-caption">換一個喜歡的氣氛</span>
                  {themes.map((item) => (
                    <button
                      key={item.value}
                      onClick={() => void selectTheme(item.value)}
                      aria-pressed={theme === item.value}
                    >
                      <span
                        className={`material-swatch material-${item.value}`}
                      />
                      <span>
                        {item.name}
                        <small>{item.subtitle}</small>
                      </span>
                      {theme === item.value && <Check size={15} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              className="desk-tool"
              aria-label="房間燈"
              aria-pressed={lighting.roomOn}
              title="房間燈"
              onClick={() =>
                setLighting((current) => ({
                  ...current,
                  roomOn: !current.roomOn,
                }))
              }
            >
              <Sun size={19} />
            </button>
            <button
              className="desk-tool"
              aria-label="桌燈"
              aria-pressed={lighting.lampOn}
              title="桌燈"
              onClick={() =>
                setLighting((current) => ({
                  ...current,
                  lampOn: !current.lampOn,
                }))
              }
            >
              <LampDesk size={19} />
            </button>
            <button
              className="desk-tool"
              aria-label="操作說明"
              aria-expanded={helpOpen}
              aria-controls="desk-help"
              title="操作說明"
              onClick={() => {
                setHelpOpen(!helpOpen);
                setThemeOpen(false);
              }}
            >
              <CircleHelp size={19} />
            </button>
          </div>
          <span
            className={`save-status ${connectionError ? "status-error" : ""}`}
            role="status"
          >
            {saving ? (
              <LoaderCircle className="spin" size={13} />
            ) : connectionError ? (
              <HardDrive size={13} />
            ) : (
              <span className="status-dot" />
            )}
            {saving
              ? "正在儲存"
              : connectionError
                ? "連線中斷"
                : board
                  ? "已儲存於本機"
                  : "正在打開桌面"}
          </span>
          {!board && !connectionError && (
            <div className="desk-loading">
              <LoaderCircle size={22} className="spin" />
              <span>正在為你打開桌面…</span>
            </div>
          )}
          {sceneError && (
            <div className="scene-error" role="alert">
              <h2>3D 桌面暫時無法顯示</h2>
              <p>{sceneError}</p>
              <p>
                請使用支援 WebGL
                的瀏覽器，並開啟硬體加速。你仍可打開文件夾與垃圾桶。
              </p>
              <div className="scene-error-actions">
                <button onClick={() => openContainer("folder")}>
                  <Folder size={16} /> 文件夾
                </button>
                <button onClick={() => openContainer("trash")}>
                  <Trash2 size={16} /> 垃圾桶
                </button>
              </div>
            </div>
          )}
          {dropTarget && (
            <div className={`drop-hint drop-hint-${dropTarget}`} role="status">
              {dropTarget === "folder" ? (
                <Folder size={17} />
              ) : (
                <Trash2 size={17} />
              )}
              {dropTarget === "folder"
                ? "放開，收進文件夾"
                : "放開，丟進垃圾桶"}
            </div>
          )}
          {helpOpen && (
            <aside
              className="help-popover"
              id="desk-help"
              aria-label="操作說明"
            >
              <div>
                <h2>像整理自己的桌面一樣。</h2>
                <button
                  className="icon-button"
                  aria-label="關閉說明"
                  onClick={() => setHelpOpen(false)}
                >
                  <X size={17} />
                </button>
              </div>
              <p>
                <strong>拖曳紙疊</strong>
                撕下一張，放在桌上後雙擊書寫。點一下紙疊或按 N 可直接書寫。
              </p>
              <p>
                <strong>按住 V</strong>{" "}
                暫時看穿桌上物件，放開即恢復。紙條與物件最多可有一半超出畫面，仍會留在桌上；翻倒的垃圾桶可雙擊扶正。
              </p>
              <p>
                <strong>旋轉把手</strong>{" "}
                移到紙條或物件邊緣拖曳圓形箭頭繞中心旋轉，按住 Shift 吸附 15°；雙擊把手或按 0 歸零。
              </p>
              <p>
                <strong>房間燈與桌燈可獨立開關</strong>
                拖曳燈頭時，照射方向跟著畫面上的拖曳方向移動；點燈座開關，工具列也可獨立控制兩種燈。
              </p>
              <p>
                <strong>拖曳鉛筆或按住 Shift 拖紙疊，可搬動整組文具</strong>
                文件夾、垃圾桶和燈座也能直接拖動，放穩後會自動儲存位置。
              </p>
              <p>
                <strong>拖曳紙條</strong>自由擺放，位置的意義由你決定。
              </p>
              <p>
                <strong>雙擊紙條</strong>閱讀完整內容，或編輯 Markdown。
              </p>
              <p>
                <strong>拖進文件夾</strong>保留起來，日後再翻閱。
              </p>
              <p>
                <strong>拖進垃圾桶</strong>30 天內可取回，到期自動清除。
              </p>
              <footer>所有內容都存在本機，沒有自動工作追蹤。</footer>
            </aside>
          )}
        </div>
      </main>
      {connectionError && (
        <div className="connection-banner" role="alert">
          <span>無法連上本機服務：{connectionError}</span>
          <button onClick={() => void refresh()}>重新連線</button>
        </div>
      )}
      {notice && (
        <div
          className={`notice ${notice.error ? "notice-error" : ""}`}
          role={notice.error ? "alert" : "status"}
        >
          {!notice.error && <CheckCheck size={17} />}
          <span>{notice.text}</span>
          <button aria-label="關閉通知" onClick={() => setNotice(null)}>
            <X size={15} />
          </button>
        </div>
      )}
      {container === "folder" && (
        <OpenFolder
          drawer={drawer}
          notes={collectionNotes}
          search={search}
          saving={saving > 0}
          onSearch={setSearch}
          onClose={() => setContainer(null)}
          onEdit={(note) => setEditor({ note })}
          onRestore={(note) => void moveNote(note, "desk")}
          preview={(note) => <Markdown content={note.content} />}
        />
      )}
      {container === "trash" && (
        <>
          <button
            className="drawer-backdrop"
            onClick={() => setContainer(null)}
            aria-label="關閉收納清單"
            tabIndex={-1}
          />
          <aside
            ref={drawer}
            className="collection-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="collection-title"
          >
            <div className="collection-header">
              <span className="collection-symbol">
                <Trash2 size={27} strokeWidth={1.2} />
              </span>
              <button
                className="icon-button"
                onClick={() => setContainer(null)}
                aria-label="關閉清單"
              >
                <X size={21} />
              </button>
              <span className="eyebrow">A LITTLE ROOM TO CHANGE YOUR MIND</span>
              <h2 id="collection-title">暫時放下的事</h2>
              <p>丟入後保留 30 天，期間隨時可以取回。</p>
            </div>
            <label className="collection-search">
              <Search size={17} />
              <input
                autoFocus
                aria-label="搜尋紙條"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="找找紙上寫過的字…"
              />
              {search && (
                <button
                  className="icon-button"
                  aria-label="清除搜尋"
                  onClick={() => setSearch("")}
                >
                  <X size={15} />
                </button>
              )}
            </label>
            <div className="collection-results">
              <span className="result-count">
                {collectionNotes.length} 張紙條{search && "符合搜尋"}
              </span>
              {collectionNotes.map((note) => {
                const days = note.trashedAt
                  ? Math.max(
                      0,
                      Math.ceil(
                        (new Date(note.trashedAt).getTime() +
                          30 * 86400000 -
                          Date.now()) /
                          86400000,
                      ),
                    )
                  : null;
                return (
                  <div
                    className={`collection-item tone-${note.color}`}
                    key={note.id}
                  >
                    <button
                      className="collection-item-main"
                      onClick={() => setEditor({ note })}
                    >
                      <span className="collection-content">
                        {note.content || "空白便條"}
                      </span>
                      <span className="collection-meta">
                        {collectionDateFormat.format(new Date(note.updatedAt))}
                        {days !== null && <span>剩 {days} 天</span>}
                      </span>
                    </button>
                    <button
                      className="restore-button"
                      onClick={() => void moveNote(note, "desk")}
                      disabled={saving > 0}
                      aria-label="取回紙條"
                      title="取回桌面"
                    >
                      <ArrowUpRight size={18} />
                    </button>
                  </div>
                );
              })}
              {!collectionNotes.length && (
                <div className="empty-collection">
                  <Trash2 size={35} strokeWidth={1} />
                  <p>{search ? "還沒找到這段文字" : "這裡目前空空的。"}</p>
                  <span>
                    {search
                      ? "試試另一個關鍵字。"
                      : "不需要的紙條可以拖進垃圾桶。"}
                  </span>
                </div>
              )}
            </div>
            <footer className="collection-footer">
              <HardDrive size={14} />
              到期資料會在程式啟動與運作時清除
            </footer>
          </aside>
        </>
      )}
      {editor && (
        <Editor
          key={editor.note?.id ?? "new"}
          note={editor.note}
          onSave={saveEditor}
          onClose={() => setEditor(null)}
        />
      )}
      {deskNotes.map((note) =>
        createPortal(
          <article
            className={`paper tone-${note.color} ${draggingId === note.id ? "paper-dragging" : ""}`}
            aria-label={
              note.content
                ? `便條紙：${note.content.slice(0, 60)}`
                : "空白便條紙"
            }
            tabIndex={0}
            onPointerDown={(event) => beginDrag(event, note)}
            onPointerMove={drag}
            onPointerUp={(event) => endDrag(event)}
            onPointerCancel={(event) => endDrag(event, true)}
            onLostPointerCapture={(event) => endDrag(event, true)}
            onDragStart={(event) => event.preventDefault()}
            onDoubleClick={() => {
              if (
                Date.now() >= suppressOpenUntil.current &&
                !busyNotes.current.has(note.id)
              )
                setEditor({ note });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !busyNotes.current.has(note.id))
                setEditor({ note });
            }}
          >
            <div className="paper-top">
              <span className="paper-number">
                NOTE {String(board!.notes.indexOf(note) + 1).padStart(2, "0")}
              </span>
              <GripHorizontal size={20} strokeWidth={1} />
            </div>
            <div className="paper-content">
              {note.content ? (
                <Markdown content={note.content} />
              ) : (
                <p className="blank-paper">留一點想法在這裡…</p>
              )}
            </div>
            <div className="paper-bottom">
              <span>
                {collectionDateFormat.format(new Date(note.createdAt))}
              </span>
              <span>
                雙擊編輯 <ArrowUpRight size={13} />
              </span>
            </div>
          </article>,
          noteElements.current.get(note.id)!,
          note.id,
        ),
      )}
    </div>
  );
}
