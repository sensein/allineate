// Messages between a page and its reader worker.
import type { Box3, FileRef, ValueWindow, VolumeLevel } from '@hwseg/core';
import type { OpenedInfo, OpenOptions } from './image.js';
import type { Input, Samples } from './types.js';

export type ReaderCall =
  | { op: 'open'; files: Input[]; options: OpenOptions }
  | { op: 'read'; image: number; level: number; box: Box3 }
  | { op: 'look'; image: number; z: number[] }
  | { op: 'window'; image: number; z: number }
  | { op: 'fingerprint'; file: File }
  | { op: 'close'; image: number };
export interface OpenReply {
  image: number;
  opened: OpenedInfo;
  levels: VolumeLevel[];
}
export interface ReaderResults {
  open: OpenReply;
  read: Samples;
  look: null;
  window: ValueWindow[];
  fingerprint: FileRef;
  close: null;
}
export type ReaderRequest = (ReaderCall & { n: number }) | { op: 'ping' };
export type ReaderReply =
  | { n: number; ok: true; value: unknown }
  | { n: number; ok: false; name: string; message: string; transient?: boolean; passing?: boolean }
  | { pong: true };
