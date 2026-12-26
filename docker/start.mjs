// Entry point of the root Dockerfile's image.
//
// Next builds request.url from the address it was told to listen on, never
// from the Host header. In a container that is 0.0.0.0, so the https redirect,
// the cross-site check and the OAuth routes would all see the wrong origin.
// Here Next is told the public address and only the socket is bound to
// 0.0.0.0:3000.
import net from "node:net";

const LISTEN_PORT = 3000;
const appUrl = new URL(process.env.NEXT_PUBLIC_APP_URL);

process.env.HOSTNAME = appUrl.hostname;
const publicPort = Number(appUrl.port) || (appUrl.protocol === "https:" ? 443 : 80);
process.env.PORT = String(publicPort);

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (_port, _host, ...rest) {
  // Next reads the port back from the socket, so that has to agree too.
  const address = this.address;
  this.address = () => {
    const bound = address.call(this);
    return bound && { ...bound, port: publicPort };
  };
  return listen.call(this, LISTEN_PORT, "0.0.0.0", ...rest);
};

await import("./server.js");
