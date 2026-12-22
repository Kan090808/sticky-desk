export type Location = "desk" | "folder" | "trash";
export type NoteColor = "cream" | "sage" | "rose" | "blue";
export type Theme = "oak" | "walnut" | "ivory";
export type DeskObject = "folder" | "trash" | "lamp" | "stationery";
export interface DeskPosition {
  x: number;
  y: number;
}
export type DeskLayout = Record<DeskObject, DeskPosition>;
export interface DeskPose {
  position: [number, number, number];
  /** Unit quaternion in xyzw order. */
  rotation: [number, number, number, number];
  fallen: boolean;
}

export interface Note {
  id: string;
  content: string;
  location: Location;
  x: number;
  y: number;
  rotation: number;
  color: NoteColor;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

export interface Board {
  notes: Note[];
  settings: {
    theme: Theme;
    layout: DeskLayout;
    poses?: Record<string, DeskPose>;
  };
}
