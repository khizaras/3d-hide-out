import { Server, WebSocketTransport, matchMaker } from "colyseus";
import { HideoutRoom } from "./room.js";

const PORT = Number(process.env.PORT ?? 2567);

const app = new Server({
  transport: new WebSocketTransport(),
  express: (expressApp) => {
    expressApp.get("/health", (_req: unknown, res: { json: (body: unknown) => void }) => {
      res.json({ ok: true, service: "hideout-server" });
    });
    expressApp.get("/rooms", async (_req: unknown, res: { json: (body: unknown) => void }) => {
      const rooms = await matchMaker.query({ name: "hideout" });
      res.json(
        rooms.map((r) => ({
          roomId: r.roomId,
          name: r.metadata?.name ?? "HIDEOUT",
          mapId: typeof r.metadata?.mapId === "string" ? r.metadata.mapId : undefined,
          clients: r.clients,
          maxClients: r.maxClients,
          locked: r.locked,
        })),
      );
    });
    expressApp.get("/", (_req: unknown, res: { json: (body: unknown) => void }) => {
      res.json({ name: "HIDEOUT", version: "0.1.0", rooms: ["hideout"] });
    });
  },
});

app.define("hideout", HideoutRoom);

app.listen(PORT).then(() => {
  console.log(`[hideout] Colyseus server listening on http://localhost:${PORT}`);
});

export { app };
