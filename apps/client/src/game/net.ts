import { Client, type Room } from "@colyseus/sdk";
import { ClientMessages, ServerMessages, type Snapshot, type ServerEvent } from "@hideout/shared";

export const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? "ws://localhost:2567";

export interface NetCallbacks {
  onSnapshot(snap: Snapshot): void;
  onEvent(event: ServerEvent): void;
  onError(message: string): void;
  onLeave(code: number): void;
}

export class NetClient {
  readonly room: Room;
  private seq = 0;
  private callbacks: NetCallbacks;
  private lastPing = 0;
  pingMs = 0;

  private constructor(room: Room, callbacks: NetCallbacks) {
    this.room = room;
    this.callbacks = callbacks;
    room.onMessage(ServerMessages.Snapshot, (snap: Snapshot) => {
      this.pingMs = performance.now() - this.lastPing;
      this.callbacks.onSnapshot(snap);
    });
    room.onMessage(ServerMessages.Event, (event: ServerEvent) => this.callbacks.onEvent(event));
    room.onMessage(ServerMessages.Error, (msg: { message: string }) => this.callbacks.onError(msg.message));
    room.onLeave((code) => this.callbacks.onLeave(code));
  }

  static async create(name: string, callbacks: NetCallbacks, options?: Record<string, unknown>): Promise<NetClient> {
    const sdk = new Client(SERVER_URL);
    const room = await sdk.create("hideout", { name, ...(options ?? {}) });
    return new NetClient(room, callbacks);
  }

  static async join(roomId: string, name: string, callbacks: NetCallbacks): Promise<NetClient> {
    const sdk = new Client(SERVER_URL);
    const room = await sdk.joinById(roomId, { name });
    return new NetClient(room, callbacks);
  }

  static async listRooms(): Promise<{ roomId: string; clients: number; name?: string; mapId?: string }[]> {
    const httpUrl = SERVER_URL.replace(/^ws/, "http");
    const res = await fetch(`${httpUrl}/rooms`);
    if (!res.ok) throw new Error(`room list failed: ${res.status}`);
    return (await res.json()) as { roomId: string; clients: number; name?: string; mapId?: string }[];
  }

  sendInput(input: { mx: number; mz: number; yaw: number; pitch?: number; jump: boolean; jumpPressed?: boolean; sprint: boolean; crouch: boolean; rotate?: number }): void {
    this.lastPing = performance.now();
    this.room.send(ClientMessages.Input, { seq: ++this.seq, ...input });
  }

  selectProp(propId: string): void {
    this.room.send(ClientMessages.SelectProp, { propId });
  }

  changeDisguise(propId: string): void {
    this.room.send(ClientMessages.ChangeDisguise, { propId });
  }

  placeDecoy(): void {
    this.room.send(ClientMessages.PlaceDecoy, {});
  }

  stun(): void {
    this.room.send(ClientMessages.Stun, {});
  }

  detect(yaw: number, pitch?: number): void {
    this.room.send(ClientMessages.Detect, { seq: ++this.seq, yaw, pitch });
  }

  /**
   * Fire the sidearm. Only the aim direction is sent: the server decides the
   * hit, the rate limit and the ammo cost, so nothing here can be trusted or
   * exploited by the client.
   */
  shoot(yaw: number, pitch?: number): void {
    this.room.send(ClientMessages.Shoot, { seq: ++this.seq, yaw, pitch });
  }

  reload(): void {
    this.room.send(ClientMessages.Reload, { seq: ++this.seq });
  }

  detectorPulse(): void {
    this.room.send(ClientMessages.DetectorPulse, {});
  }

  startRound(botFill: number, hunterCount?: number): void {
    this.room.send(ClientMessages.StartRound, { botFill, ...(hunterCount ? { hunterCount } : {}) });
  }

  setReady(ready: boolean): void {
    this.room.send(ClientMessages.SetReady, { ready });
  }

  setBotFill(botFill: number): void {
    this.room.send(ClientMessages.SetBotFill, { botFill });
  }

  rematch(): void {
    this.room.send(ClientMessages.Rematch, {});
  }

  chat(text: string): void {
    this.room.send(ClientMessages.Chat, { text });
  }

  leave(): void {
    this.room.leave();
  }
}
