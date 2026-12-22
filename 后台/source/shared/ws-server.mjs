/**
 * 轻量 RFC6455 WebSocket 服务端（纯 Node 内置模块，无第三方依赖）。
 *
 * 只覆盖 ACP JSON-RPC 需要的文本帧：握手、掩码校验、分片重组、ping/pong、close。
 * 用于 `agent-server-stdio.mjs --ws-port` 给外部 IDE / 浏览器宿主提供 WebSocket 传输。
 */
import { createHash } from "node:crypto";
import http from "node:http";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

function writeFrame(socket, opcode, payload = Buffer.alloc(0)) {
  if (socket.destroyed) return;
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  socket.write(Buffer.concat([header, payload]));
}

export function createWebSocketServer(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const port = Number.isFinite(Number(options.port)) ? Number(options.port) : 0;
  const wsPath = typeof options.path === "string" && options.path ? options.path : null;
  const log = options.log ?? (() => {});
  const onConnection = options.onConnection;
  const sockets = new Set();
  const httpServer = http.createServer((req, res) => {
    res.writeHead(426, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "WebSocket upgrade required" }));
  });

  httpServer.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (wsPath && url.pathname !== wsPath) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const key = req.headers["sec-websocket-key"];
      const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
      if (!key || upgrade !== "websocket") {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const accept = createHash("sha1").update(String(key) + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      sockets.add(socket);

      const messageHandlers = [];
      const closeHandlers = [];
      let closed = false;
      let buffer = Buffer.alloc(0);
      let fragments = [];
      let fragmentOpcode = 0;

      const finishClose = () => {
        if (closed) return;
        closed = true;
        sockets.delete(socket);
        for (const handler of closeHandlers) {
          try {
            handler();
          } catch (error) {
            log(`WebSocket close 回调异常：${error instanceof Error ? error.message : String(error)}`);
          }
        }
      };

      const client = {
        send(message) {
          if (closed) return;
          const text = typeof message === "string" ? message : JSON.stringify(message);
          writeFrame(socket, 0x1, Buffer.from(text, "utf8"));
        },
        close(code = 1000, reason = "") {
          if (closed) return;
          const reasonBuf = Buffer.from(String(reason), "utf8").subarray(0, 123);
          const payload = Buffer.alloc(2 + reasonBuf.length);
          payload.writeUInt16BE(code, 0);
          reasonBuf.copy(payload, 2);
          writeFrame(socket, 0x8, payload);
          socket.end();
          finishClose();
        },
        onMessage(handler) {
          if (typeof handler === "function") messageHandlers.push(handler);
        },
        onClose(handler) {
          if (typeof handler === "function") closeHandlers.push(handler);
        },
      };

      const emitText = (text) => {
        for (const handler of messageHandlers) {
          try {
            handler(text);
          } catch (error) {
            log(`WebSocket 消息处理异常：${error instanceof Error ? error.message : String(error)}`);
          }
        }
      };

      const handleFrame = (fin, opcode, payload) => {
        if (opcode === 0x0) {
          if (!fragmentOpcode) {
            client.close(1002, "unexpected continuation frame");
            return;
          }
          fragments.push(payload);
          const total = fragments.reduce((sum, item) => sum + item.length, 0);
          if (total > MAX_PAYLOAD_BYTES) {
            client.close(1009, "payload too large");
            return;
          }
          if (!fin) return;
          const whole = Buffer.concat(fragments);
          const op = fragmentOpcode;
          fragments = [];
          fragmentOpcode = 0;
          if (op === 0x1) emitText(whole.toString("utf8"));
          else client.close(1003, "binary frames are not supported");
          return;
        }
        if (opcode === 0x1 || opcode === 0x2) {
          if (fragmentOpcode) {
            client.close(1002, "interleaved data frames");
            return;
          }
          if (!fin) {
            fragmentOpcode = opcode;
            fragments = [payload];
            return;
          }
          if (opcode === 0x1) emitText(payload.toString("utf8"));
          else client.close(1003, "binary frames are not supported");
          return;
        }
        if (opcode === 0x8) {
          client.close(1000, "");
          return;
        }
        if (opcode === 0x9) {
          writeFrame(socket, 0xa, payload);
          return;
        }
        if (opcode === 0xa) return;
        client.close(1002, `unsupported opcode ${opcode}`);
      };

      const feed = (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          if (closed) return;
          if (buffer.length < 2) return;
          const b0 = buffer[0];
          const b1 = buffer[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let length = b1 & 0x7f;
          let offset = 2;
          if (length === 126) {
            if (buffer.length < 4) return;
            length = buffer.readUInt16BE(2);
            offset = 4;
          } else if (length === 127) {
            if (buffer.length < 10) return;
            const big = buffer.readBigUInt64BE(2);
            if (big > BigInt(MAX_PAYLOAD_BYTES)) {
              client.close(1009, "payload too large");
              return;
            }
            length = Number(big);
            offset = 10;
          }
          if (!masked) {
            client.close(1002, "client frame must be masked");
            return;
          }
          if (length > MAX_PAYLOAD_BYTES) {
            client.close(1009, "payload too large");
            return;
          }
          if (buffer.length < offset + 4 + length) return;
          const mask = buffer.subarray(offset, offset + 4);
          offset += 4;
          const payload = Buffer.from(buffer.subarray(offset, offset + length));
          buffer = buffer.subarray(offset + length);
          for (let i = 0; i < payload.length; i += 1) {
            payload[i] ^= mask[i % 4];
          }
          handleFrame(fin, opcode, payload);
        }
      };

      socket.on("data", feed);
      socket.on("close", finishClose);
      socket.on("error", (error) => {
        log(`WebSocket 连接错误：${error instanceof Error ? error.message : String(error)}`);
        finishClose();
      });

      if (typeof onConnection === "function") onConnection(client, req);
      if (head && head.length) feed(head);
    } catch (error) {
      log(`WebSocket 握手失败：${error instanceof Error ? error.message : String(error)}`);
      try {
        socket.destroy();
      } catch (destroyError) {
        log(`WebSocket 销毁失败连接异常：${destroyError instanceof Error ? destroyError.message : String(destroyError)}`);
      }
    }
  });

  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    httpServer.once("error", onError);
    httpServer.listen(port, host, () => {
      httpServer.off("error", onError);
      const address = httpServer.address();
      const actualPort = address && typeof address === "object" ? address.port : port;
      resolve({
        port: actualPort,
        host,
        server: httpServer,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) {
              try {
                socket.destroy();
              } catch (error) {
                log(`WebSocket 关闭连接异常：${error instanceof Error ? error.message : String(error)}`);
              }
            }
            sockets.clear();
            httpServer.close(() => done());
          }),
      });
    });
  });
}