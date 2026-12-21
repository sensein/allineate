// The transport boundary (design 4.1). Collaboration code talks to peers only through this interface, so the WebRTC
// library (Trystero, phase P2) can be replaced, and tests run against MemoryTransport with injected faults.
//
// Contract:
// - Payloads are JSON text. Receivers measure the text against the channel's size cap before parsing it (schema.ts), so
//   a transport must hand over the text as received, and must not parse or re-encode it.
// - `from` is the authenticated sender: its `userId` is the one the connection's identity handshake verified (Trystero
//   binds it to the DTLS fingerprints). A transport that cannot authenticate the sender must not implement this interface.
// - Delivery may be lossy, duplicated or out of order; everything above the transport tolerates that (the author-log sync
//   repairs gaps with heads exchange and pulls). Data channels are in fact reliable and ordered, but reconnects are not.
// - Request / answer patterns (log sync, the current view) are built on `send` with request ids (sync.ts); there is no
//   separate request primitive.

import type { Unsubscribe } from './events.js';

export type { Unsubscribe };

export const CHANNELS = ['presence', 'view', 'cur', 'ops', 'sync', 'ctl'] as const;
/** Message channels (design 4.2). */
export type Channel = (typeof CHANNELS)[number];

/** A connected peer: one tab (`id`) of one person (`userId`, the hash of their identity key). */
export interface PeerInfo {
  readonly id: string;
  readonly userId: string;
}

export interface Message {
  readonly channel: Channel;
  readonly from: PeerInfo;
  readonly data: string;
}

export interface Transport {
  /** This endpoint. */
  readonly self: PeerInfo;
  /** Peers currently connected (not this endpoint). */
  peers(): PeerInfo[];
  /** Send to one connected peer. Unknown peers are ignored. */
  send(channel: Channel, to: string, data: string): void;
  /** Send to every connected peer. */
  broadcast(channel: Channel, data: string): void;
  /** Publish this endpoint's user state (presence); peers that connect later receive the latest value. */
  setUserState(data: string): void;
  /** The latest user state received from a peer. */
  userState(peerId: string): string | undefined;
  onMessage(handler: (m: Message) => void): Unsubscribe;
  onPeerJoin(handler: (peer: PeerInfo) => void): Unsubscribe;
  onPeerLeave(handler: (peer: PeerInfo) => void): Unsubscribe;
  onUserState(handler: (peer: PeerInfo, data: string) => void): Unsubscribe;
  /** Leave the room: peers see this endpoint leave, and nothing more is sent or delivered. */
  leave(): void;
}
