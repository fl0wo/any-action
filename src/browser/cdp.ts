type Json = Record<string, any>;

/** One WebSocket to Chrome for the whole run. Commands can be sent back to back; Chrome runs them in order. */
export class Connection {
  calls = 0;
  private nextId = 1;
  private waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  private listeners = new Set<(method: string, params: Json, sessionId?: string) => void>();

  private constructor(private socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id === undefined) {
        for (const listener of this.listeners) listener(message.method, message.params, message.sessionId);
        return;
      }
      const pending = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error.message));
      else pending?.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const { reject } of this.waiting.values()) reject(new Error("Browser connection closed"));
      this.waiting.clear();
    });
  }

  static async open(cdpUrl: string): Promise<Connection> {
    const response = await fetch(new URL("/json/version", cdpUrl));
    if (!response.ok) throw new Error(`Chrome answered HTTP ${response.status}`);
    const { webSocketDebuggerUrl } = (await response.json()) as { webSocketDebuggerUrl: string };
    // Behind a VM or a tunnel Chrome reports its own address, so keep the host we actually reached.
    const address = new URL(webSocketDebuggerUrl);
    address.host = new URL(cdpUrl).host;
    const socket = new WebSocket(address);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("Could not connect to Chrome")), { once: true });
    });
    return new Connection(socket);
  }

  send(method: string, params: Json = {}, sessionId?: string): Promise<any> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Browser connection closed"));
    const id = this.nextId++;
    this.calls++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  on(listener: (method: string, params: Json, sessionId?: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.socket.close();
  }
}
